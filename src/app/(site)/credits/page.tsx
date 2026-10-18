import type { Metadata } from "next";
import { db } from "@/lib/db";
import { getTmdbSettings } from "@/server/settings";
import { DEMO_FILES } from "@/server/providers/demo-files";

export const metadata: Metadata = { title: "海报与资料来源" };

const BACKUP_CREDITS = [
  { id: "tvmaze", name: "TVmaze", url: "https://www.tvmaze.com/", license: "CC BY-SA" },
  { id: "wikidata", name: "Wikidata / 维基百科", url: "https://www.wikidata.org/", license: "CC0 / CC BY-SA" },
  { id: "omdb", name: "OMDb API", url: "https://www.omdbapi.com/", license: "" },
];

export default async function CreditsPage() {
  const titles = await db.title.findMany({
    where: { status: "PUBLISHED" },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, originalName: true, credit: true, sourceName: true, sourceUrl: true },
  });
  const demo = DEMO_FILES.filter((f) => f.license !== "n/a");
  const tmdbTitles = await db.title.count({ where: { status: "PUBLISHED", metadataProvider: "tmdb" } });
  // Attribution for the free backup metadata sources, shown only when their data is published.
  const backupUse = await db.title.groupBy({
    by: ["metadataProvider"],
    where: { status: "PUBLISHED", metadataProvider: { in: ["tvmaze", "wikidata", "omdb"] } },
    _count: true,
  });
  const backupNotices = BACKUP_CREDITS.filter((c) => backupUse.some((u) => u.metadataProvider === c.id));
  // TMDB requires its logo next to the notice; the operator downloads the official
  // file from themoviedb.org/about/logos-attribution and points this at it.
  const logo = (await getTmdbSettings()).attributionLogo || process.env.TMDB_ATTRIBUTION_LOGO || null;

  return (
    <section className="library prose-page" aria-labelledby="library-title">
      <div className="section-heading">
        <div>
          <div className="overline">CREDITS</div>
          <h2 id="library-title">
            海报与资料来源<span className="heading-dot">.</span>
          </h2>
          <p id="section-description">所有影视作品、海报与资料的版权归其原始权利人所有。</p>
        </div>
      </div>
      <div className="prose">
        <h3>TMDB</h3>
        <p>
          {logo && (
            // Official TMDB logo supplied by the operator (set in the admin console), shown smaller than the site logo.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logo}
              alt="TMDB"
              height={16}
              style={{ height: 16, width: "auto", verticalAlign: "middle", marginRight: 8 }}
            />
          )}
          本站部分影视资料{tmdbTitles > 0 ? `（${tmdbTitles} 部作品）` : ""}来自{" "}
          <a href="https://www.themoviedb.org/" target="_blank" rel="noopener noreferrer">
            The Movie Database (TMDB)
          </a>
          。本站使用 TMDB 及其 API，但未获得 TMDB 的认可、认证或其他形式的批准，也不由 TMDB 运营。
        </p>
        <p lang="en">
          <small>
            This website uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
          </small>
        </p>
        {backupNotices.length > 0 && (
          <>
            <h3>其他资料来源</h3>
            <ul>
              {backupNotices.map((c) => (
                <li key={c.id}>
                  部分资料来自{" "}
                  <a href={c.url} target="_blank" rel="noopener noreferrer">
                    {c.name}
                  </a>
                  {c.license ? `（${c.license}）` : ""}。
                </li>
              ))}
            </ul>
          </>
        )}
        <h3>影视资料与海报</h3>
        <p>
          片库资料整理自 TMDB、Cinemeta、TVmaze 与 Wikipedia
          等来源，海报与剧照由站点所有者提供并声明已获得使用授权。本站使用了 TMDB 的资料，但未获得 TMDB
          的认可或认证。各作品的资料来源可在详情中查看。
        </p>
        <ul className="credit-list">
          {titles.map((t) => (
            <li key={t.id}>
              <strong>{t.name}</strong>
              {t.originalName && t.originalName !== t.name && <span>（{t.originalName}）</span>}
              {t.credit && <span> — {t.credit}</span>}
            </li>
          ))}
        </ul>
        <h3>演示视频</h3>
        <p>演示来源中的视频为知识共享许可的开放电影，直接从原始托管方播放，本站不保存或修改这些文件。</p>
        <ul className="credit-list">
          {demo.map((f) => (
            <li key={f.path}>
              <code>{f.path.split("/").pop()}</code> — {f.attribution} · {f.license} ·{" "}
              <a href={f.sourcePage} target="_blank" rel="noopener noreferrer">
                来源
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
