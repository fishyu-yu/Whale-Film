import Link from "next/link";
import { notFound } from "next/navigation";
import { getProgressFor, getRelated, getTitleBySlug, isFavorite, isPlayable } from "@/server/catalog";
import { generatedPoster, posterFor } from "@/server/catalog-filters";
import { sizedImage } from "@/server/metadata/images";
import { getUser } from "@/server/session";
import { FallbackImg } from "./fallback-img";
import { FavoriteButton } from "./favorite-button";

function safeSource(url: string | null): string | null {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

// Port of renderDetail() from frontend/prototype/app.js, plus CineFlow's
// playback, favourites, episode list and rights credit.
export async function DetailBody({ slug }: { slug: string }) {
  const user = await getUser();
  const title = await getTitleBySlug(slug, user?.id);
  if (!title) notFound();
  const [related, favorite, progress] = await Promise.all([
    getRelated(title, 4, user?.id),
    user ? isFavorite(user.id, title.id) : false,
    user ? getProgressFor(user.id, title.id) : [],
  ]);

  const playable = isPlayable(title);
  const resumable = progress.some((p) => !p.completed && p.positionSec > 5);
  const isTv = title.type === "SERIES";
  const pills = [title.year, ...title.genres, title.runtimeMin ? `${title.runtimeMin} 分钟` : null].filter(Boolean);
  const source = safeSource(title.sourceUrl);
  const episodes = title.seasons.flatMap((s) => s.episodes.map((e) => ({ ...e, season: s.number })));
  const cast = (Array.isArray(title.cast) ? (title.cast as { name: string }[]) : []).slice(0, 5);

  return (
    <div id="detail-body">
      {title.backdropUrl && (
        <div className="detail-backdrop">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={sizedImage(title.backdropUrl, "backdrop")} alt="" />
        </div>
      )}
      <div className="detail-layout">
        <FallbackImg
          className="detail-poster"
          src={posterFor(title, "poster-detail")}
          fallback={generatedPoster(title)}
          alt={`${title.name}海报`}
          width={400}
          height={600}
        />
        <div className="detail-copy">
          <p className="detail-kicker">THE FILM COLLECTION · {String(title.sortOrder + 1).padStart(2, "0")}</p>
          <h2 id="detail-title">{title.name}</h2>
          {title.originalName && <p className="original-title">{title.originalName}</p>}
          <div className="detail-pills">
            {pills.map((p) => (
              <span key={String(p)} className="meta-pill">
                {p}
              </span>
            ))}
          </div>
          {title.overview && <p className="detail-summary">{title.overview}</p>}
          <dl className="detail-facts">
            <div>
              <dt>导演</dt>
              <dd>{title.director || "暂未收录"}</dd>
            </div>
            <div>
              <dt>国家 / 地区</dt>
              <dd>{title.countries.join(" / ") || "暂未收录"}</dd>
            </div>
            <div>
              <dt>{isTv ? "首播年份" : "上映年份"}</dt>
              <dd>{title.year ?? "—"}</dd>
            </div>
            <div>
              <dt>{isTv ? "单集时长" : "片长"}</dt>
              <dd>{title.runtimeMin ? `${title.runtimeMin} 分钟` : "—"}</dd>
            </div>
          </dl>
          <div className="detail-language">
            <span>原始主要语言</span> {title.language || "未收录"}
          </div>
          {cast.length > 0 && (
            <div className="detail-language">
              <span>主演</span> {cast.map((c) => c.name).join(" / ")}
            </div>
          )}
          <div className="watch-actions">
            {playable ? (
              <Link className="btn btn-play" id="play-btn" href={`/watch/${title.slug}`} prefetch={false}>
                <span className="material-icons-round" aria-hidden="true">
                  play_arrow
                </span>
                {resumable ? "继续播放" : "播放"}
              </Link>
            ) : (
              <button className="btn btn-play" id="play-btn" disabled>
                <span className="material-icons-round" aria-hidden="true">
                  play_arrow
                </span>
                播放
              </button>
            )}
            <FavoriteButton titleId={title.id} initial={favorite} signedIn={!!user} />
          </div>
          {!playable && <p className="watch-note">该作品暂未上线播放源。</p>}
          {source && (
            <a className="source-link" href={source} target="_blank" rel="noopener noreferrer">
              影视资料来源 ↗
            </a>
          )}
          {title.credit && <p className="detail-credit">版权与来源：{title.credit}</p>}
        </div>
      </div>

      {isTv && episodes.length > 0 && (
        <section className="related-section episode-section" aria-labelledby="episodes-title">
          <h3 id="episodes-title">选集</h3>
          {title.seasons.map((season) => (
            <div key={season.id} className="episode-season">
              <h4>{season.name || `第 ${season.number} 季`}</h4>
              <ol className="episode-list">
                {season.episodes.map((ep) => {
                  const p = progress.find((x) => x.episodeId === ep.id);
                  const pct = p?.durationSec
                    ? Math.min(100, (p.completed ? 1 : p.positionSec / p.durationSec) * 100)
                    : 0;
                  const label = (
                    <>
                      <span className="episode-number">{ep.number}</span>
                      <span className="episode-copy">
                        <strong>{ep.name || `第 ${ep.number} 集`}</strong>
                        {ep.overview && <small>{ep.overview}</small>}
                        {pct > 0 && (
                          <span className="episode-progress">
                            <span style={{ width: `${pct}%` }} />
                          </span>
                        )}
                      </span>
                      <span className="material-icons-round" aria-hidden="true">
                        {ep._count.files > 0 ? "play_arrow" : "schedule"}
                      </span>
                    </>
                  );
                  return (
                    <li key={ep.id}>
                      {ep._count.files > 0 ? (
                        <Link href={`/watch/${title.slug}?e=${ep.id}`} prefetch={false}>
                          {label}
                        </Link>
                      ) : (
                        <span className="episode-unavailable" title="未上线">
                          {label}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </section>
      )}

      {related.length > 0 && (
        <section className="related-section">
          <h3>你可能也会喜欢</h3>
          <div className="related-grid">
            {related.map((r) => (
              <Link key={r.id} className="related-card" href={`/title/${r.slug}`} prefetch={false} replace>
                <FallbackImg
                  src={posterFor(r, "poster-thumb")}
                  fallback={generatedPoster(r)}
                  alt={`${r.name}海报`}
                  loading="lazy"
                  width={44}
                  height={66}
                />
                <span>
                  <strong>{r.name}</strong>
                  <small>
                    {r.year ?? "—"}
                    {r.genres[0] ? ` · ${r.genres[0]}` : ""}
                  </small>
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
