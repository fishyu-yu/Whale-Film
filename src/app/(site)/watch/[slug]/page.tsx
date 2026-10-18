import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Player } from "@/components/player/player";
import { getProgressFor, getTitleBySlug } from "@/server/catalog";
import { resumePosition } from "@/server/progress";
import { requireUser } from "@/server/session";

export const metadata: Metadata = { title: "播放" };

export default async function WatchPage({ params, searchParams }: PageProps<"/watch/[slug]">) {
  const { slug } = await params;
  const sp = await searchParams;
  const requested = typeof sp.e === "string" ? sp.e : undefined;
  const user = await requireUser(`/watch/${slug}${requested ? `?e=${requested}` : ""}`);

  const title = await getTitleBySlug(slug);
  if (!title) notFound();
  const progress = await getProgressFor(user.id, title.id);

  let episodeId: string | null = null;
  let label = title.name;
  let next: { href: string; label: string } | null = null;

  if (title.type === "SERIES") {
    const episodes = title.seasons.flatMap((s) =>
      s.episodes.filter((e) => e._count.files > 0).map((e) => ({ ...e, seasonNumber: s.number })),
    );
    if (episodes.length === 0) notFound();
    // Explicit choice, else the most recently watched unfinished episode, else the first one.
    const latest = progress
      .filter((p) => p.episodeId && !p.completed)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
    const current =
      episodes.find((e) => e.id === requested) ?? episodes.find((e) => e.id === latest?.episodeId) ?? episodes[0];
    episodeId = current.id;
    label = `${title.name} · S${current.seasonNumber}E${current.number}${current.name ? ` ${current.name}` : ""}`;
    const after = episodes[episodes.indexOf(current) + 1];
    if (after) next = { href: `/watch/${slug}?e=${after.id}`, label: after.name || `第 ${after.number} 集` };
  } else if (title._count.files === 0) {
    notFound();
  }

  const p = progress.find((x) => x.mediaKey === (episodeId ?? "movie"));
  const startAt = p ? resumePosition(p.positionSec, p.durationSec, p.completed) : 0;

  return (
    <section className="watch-page" aria-labelledby="watch-title">
      <div className="watch-header">
        {/* A plain link on purpose: a client-side Link would be intercepted by the detail dialog (@modal)
            and open it over this page while the video keeps playing underneath. */}
        <a href={`/title/${slug}`} className="text-button watch-back">
          <span className="material-icons-round" aria-hidden="true">
            arrow_back
          </span>
          返回详情
        </a>
        <h1 id="watch-title">{label}</h1>
      </div>
      <Player
        key={episodeId ?? title.id}
        titleId={title.id}
        episodeId={episodeId}
        label={label}
        startAt={startAt}
        next={next}
      />
      {title.credit && <p className="watch-credit">版权与来源：{title.credit}</p>}
    </section>
  );
}
