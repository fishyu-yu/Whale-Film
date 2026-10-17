// Seeds a development / demo installation:
//   1. an administrator account (SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD)
//   2. the Demo media source and its catalog metadata
//   3. one sync run that indexes and auto-matches the demo files
//   4. the 映集 frontend catalog (prisma/whale-catalog.json, SEED_WHALE_CATALOG)
// Safe to run repeatedly. Run with `npm run db:seed`.
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { databaseUrl } from "../src/server/database-url";
import { hashPassword } from "better-auth/crypto";
import { PrismaClient } from "../src/generated/prisma/client";
import { instantiateProvider } from "../src/server/providers/registry";
import { runSyncJob, uniqueSlug } from "../src/server/sync-core";
import { readFileSync } from "node:fs";
import { DEMO_FACTS, DEMO_TITLES } from "../src/server/metadata/open-movies-catalog";

const db = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: databaseUrl(),
    max: 1,
    idleTimeoutMillis: Number(process.env.DATABASE_IDLE_TIMEOUT_MS ?? 10_000),
  }),
});

// Catalog shipped with the 映集 frontend (fishyu-yu/Whale-Film). Artwork lives
// in public/media; the site owner states it holds the rights to use it.
type WhaleItem = {
  id: string;
  type: "movie" | "tv";
  channel: "movie" | "tv" | "anime";
  title: string;
  originalTitle?: string;
  year: number;
  countries: string[];
  genres: string[];
  runtime?: number;
  summary?: string;
  director?: string;
  language?: string;
  poster?: string;
  backdrop?: string;
  logo?: string;
  rating?: number;
  ratingSource?: string;
  source?: string;
  sourceUrl?: string;
  order: number;
};

// Spotlight titles, as listed in the frontend's heroTitles.
const WHALE_FEATURED = ["千与千寻", "蝙蝠侠：黑暗骑士", "星际穿越", "沙丘2", "银翼杀手2049", "爱乐之城", "降临"];
const media = (p?: string) => (p ? `/media/${p.split("/").pop()}` : null);

async function seedWhaleCatalog() {
  const catalog = JSON.parse(readFileSync(new URL("./whale-catalog.json", import.meta.url), "utf8")) as {
    items: WhaleItem[];
  };
  let created = 0;
  for (const item of catalog.items) {
    const data = {
      type: item.type === "tv" ? ("SERIES" as const) : ("MOVIE" as const),
      isAnime: item.channel === "anime",
      name: item.title,
      originalName: item.originalTitle ?? null,
      year: item.year,
      countries: item.countries ?? [],
      genres: item.genres ?? [],
      runtimeMin: item.runtime ?? null,
      overview: item.summary ?? null,
      director: item.director ?? null,
      language: item.language ?? null,
      posterUrl: media(item.poster),
      backdropUrl: media(item.backdrop),
      logoUrl: media(item.logo),
      rating: item.rating ?? null,
      ratingSource: item.ratingSource ?? null,
      sourceName: item.source ?? null,
      sourceUrl: item.sourceUrl ?? null,
      sortOrder: item.order,
      featured: WHALE_FEATURED.includes(item.title),
      credit: `资料：${item.source ?? "编辑整理"}。图片由站点所有者提供。`,
      metadataSource: "MANUAL" as const,
    };
    const existing = await db.title.findUnique({ where: { externalId: item.id }, select: { id: true } });
    if (existing) {
      await db.title.update({ where: { id: existing.id }, data });
    } else {
      await db.title.create({
        data: {
          ...data,
          externalId: item.id,
          slug: await uniqueSlug(db, `${item.originalTitle ?? item.title} ${item.year}`),
          status: "PUBLISHED",
          publishedAt: new Date(),
        },
      });
      created++;
    }
  }
  console.log(`· 映集 catalog: ${catalog.items.length} titles (${created} new)`);
}

async function seedAdmin() {
  const email = process.env.SEED_ADMIN_EMAIL?.toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password) {
    console.log("· SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set, skipping admin account");
    return;
  }
  if (process.env.NODE_ENV === "production" && password.length < 12) {
    throw new Error("SEED_ADMIN_PASSWORD must be at least 12 characters in production");
  }
  const existing = await db.user.findUnique({ where: { email } });
  if (existing) {
    if (existing.role !== "admin") await db.user.update({ where: { id: existing.id }, data: { role: "admin" } });
    console.log(`· admin ${email} already exists`);
    return;
  }
  const id = randomUUID();
  await db.user.create({
    data: {
      id,
      email,
      name: "Administrator",
      emailVerified: true,
      role: "admin",
      // Better Auth's own hasher, so the account works with its sign-in flow.
      accounts: {
        create: { id: randomUUID(), accountId: id, providerId: "credential", password: await hashPassword(password) },
      },
    },
  });
  console.log(`· created admin ${email}`);
}

async function seedDemo() {
  let source = await db.mediaSource.findFirst({ where: { provider: "demo" } });
  if (!source) {
    source = await db.mediaSource.create({
      data: { name: "Demo · Blender Open Movies", provider: "demo", status: "CONNECTED" },
    });
    console.log("· created demo media source");
  }

  for (const [i, t] of DEMO_TITLES.entries()) {
    const existing = await db.title.findFirst({ where: { originalName: t.originalName ?? t.name, type: t.type } });
    const facts = DEMO_FACTS[t.originalName ?? t.name];
    const data = {
      director: facts?.director ?? null,
      countries: facts?.countries ?? [],
      language: facts?.language ?? null,
      // After the curated 映集 catalog.
      sortOrder: 1000 + i,
      name: t.name,
      originalName: t.originalName ?? t.name,
      type: t.type,
      isAnime: t.isAnime,
      year: t.year,
      runtimeMin: t.runtimeMin ?? null,
      genres: t.genres,
      overview: t.overview,
      credit: t.credit,
      metadataSource: "MANUAL" as const,
    };
    const title = existing
      ? await db.title.update({ where: { id: existing.id }, data })
      : await db.title.create({
          data: { ...data, slug: await uniqueSlug(db, `${t.originalName ?? t.name} ${t.year}`) },
        });

    for (const ep of t.episodes ?? []) {
      const season = await db.season.upsert({
        where: { titleId_number: { titleId: title.id, number: ep.season } },
        create: { titleId: title.id, number: ep.season },
        update: {},
      });
      await db.episode.upsert({
        where: { seasonId_number: { seasonId: season.id, number: ep.number } },
        create: { seasonId: season.id, number: ep.number, name: ep.name, overview: ep.overview },
        update: { name: ep.name, overview: ep.overview },
      });
    }
  }

  const job = await db.syncJob.create({ data: { sourceId: source.id } });
  const stats = await runSyncJob(
    db,
    job.id,
    instantiateProvider("demo", { config: {}, secrets: {}, rootPath: source.rootPath }),
  );
  console.log(`· demo sync: ${stats.filesSeen} files, ${stats.filesAdded} new, ${stats.filesMatched} matched`);

  // Publish the curated demo titles that now have files. Titles created from
  // unknown filenames stay DRAFT for an administrator to review.
  const names = DEMO_TITLES.map((t) => t.originalName ?? t.name);
  const toPublish = await db.title.findMany({
    where: { originalName: { in: names }, status: "DRAFT", files: { some: { missing: false } } },
    select: { id: true },
  });
  for (const [i, t] of toPublish.entries()) {
    await db.title.update({
      where: { id: t.id },
      data: { status: "PUBLISHED", publishedAt: new Date(Date.now() - i * 60_000) },
    });
  }
  console.log(`· published ${toPublish.length} demo titles`);
}

async function main() {
  await seedAdmin();
  if (process.env.SEED_DEMO !== "false") await seedDemo();
  if (process.env.SEED_WHALE_CATALOG !== "false") await seedWhaleCatalog();
}

main()
  .then(() => db.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await db.$disconnect();
    process.exit(1);
  });
