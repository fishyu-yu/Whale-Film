import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Player } from "@/components/player/player";
import { db } from "@/lib/db";
import { requireUser } from "@/server/session";
import { analyzePlayUrl } from "@/server/tvbox/playback";
import { getTvboxSettings, viewerOf } from "@/server/tvbox/service";
import { AccessError, clientFor, requireUsableSite } from "@/server/tvbox/service-core";
import type { VodDetail } from "@/server/tvbox/types";

export const metadata: Metadata = { title: "影视源播放" };

const num = (v: unknown) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : 0);

export default async function SourceWatchPage({ searchParams }: PageProps<"/sources/watch">) {
  const sp = await searchParams;
  const siteId = typeof sp.site === "string" ? sp.site : "";
  const vodId = typeof sp.vod === "string" ? sp.vod : "";
  const user = await requireUser(`/sources/watch?site=${encodeURIComponent(siteId)}&vod=${encodeURIComponent(vodId)}`);
  if (!siteId || !vodId) notFound();

  let detail: VodDetail | null = null;
  let error: string | null = null;
  let siteName = "";
  try {
    const site = await requireUsableSite(db, viewerOf(user), siteId);
    siteName = site.name;
    detail = await clientFor(site, await getTvboxSettings()).detail(vodId);
  } catch (e) {
    if (e instanceof AccessError) notFound();
    error = (e as Error).message;
  }
  if (!detail) {
    return (
      <section className="watch-page">
        <p className="tvbox-status tvbox-failed" role="alert">
          获取影片信息失败：{error}。可以返回搜索结果换一个站点。
        </p>
        <Link href="/sources" className="text-button">
          返回影视源搜索
        </Link>
      </section>
    );
  }

  const lineIndex = Math.min(num(sp.line), Math.max(0, detail.lines.length - 1));
  const line = detail.lines[lineIndex];
  const episodeIndex = Math.min(num(sp.ep), Math.max(0, (line?.episodes.length ?? 1) - 1));
  const episode = line?.episodes[episodeIndex];
  const playable = episode ? !["unsupported", "needs-auth"].includes(analyzePlayUrl(episode.url).kind) : false;
  const base = `/sources/watch?site=${encodeURIComponent(siteId)}&vod=${encodeURIComponent(vodId)}`;

  return (
    <section className="watch-page" aria-labelledby="watch-title">
      <div className="watch-header">
        <Link href="/sources" className="text-button watch-back">
          <span className="material-icons-round" aria-hidden="true">
            arrow_back
          </span>
          返回搜索
        </Link>
        <h1 id="watch-title">
          {detail.name}
          {line && episode ? ` · ${line.name} · ${episode.name}` : ""}
        </h1>
      </div>

      {line && episode && playable ? (
        <Player
          key={`${siteId}:${vodId}:${lineIndex}:${episodeIndex}`}
          titleId=""
          label={detail.name}
          startAt={0}
          tvbox={{ siteId, vodId, line: lineIndex, episode: episodeIndex }}
        />
      ) : (
        <p className="tvbox-status tvbox-failed" role="alert">
          {line ? "该条目是网盘分享、磁力或浏览器不支持的格式，无法播放，请换一条线路。" : "站点没有返回播放线路。"}
        </p>
      )}

      <div className="tvbox-lines">
        <p className="tvbox-status">
          来源：{siteName} · {[detail.year, detail.typeName, detail.area].filter(Boolean).join(" · ")}
        </p>
        <div className="player-sources" role="group" aria-label="线路">
          <span className="player-sources-label">线路</span>
          {detail.lines.map((l, i) => (
            <Link
              key={l.name + i}
              href={`${base}&line=${i}`}
              className={`player-source${i === lineIndex ? " is-active" : ""}`}
              prefetch={false}
            >
              {l.name}
            </Link>
          ))}
        </div>
        {line && (
          <div className="player-sources" role="group" aria-label="选集">
            <span className="player-sources-label">选集</span>
            {line.episodes.map((e) => (
              <Link
                key={e.index}
                href={`${base}&line=${lineIndex}&ep=${e.index}`}
                className={`player-source${e.index === episodeIndex ? " is-active" : ""}`}
                prefetch={false}
              >
                {e.name}
              </Link>
            ))}
          </div>
        )}
        {detail.description && <p className="tvbox-desc">{detail.description}</p>}
      </div>
    </section>
  );
}
