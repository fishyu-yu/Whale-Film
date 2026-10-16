// Seeds a development / demo installation:
//   1. an administrator account (SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD)
//   2. the Demo media source and its catalog metadata
//   3. one sync run that indexes and auto-matches the demo files
// Safe to run repeatedly. Run with `npm run db:seed`.
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";
import { PrismaClient } from "../src/generated/prisma/client";
import { instantiateProvider } from "../src/server/providers/registry";
import { runSyncJob, uniqueSlug } from "../src/server/sync-core";
import { DEMO_TITLES } from "./demo-catalog";

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, max: 1 }) });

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

  for (const t of DEMO_TITLES) {
    const existing = await db.title.findFirst({ where: { originalName: t.originalName ?? t.name, type: t.type } });
    const data = {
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
}

main()
  .then(() => db.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await db.$disconnect();
    process.exit(1);
  });
