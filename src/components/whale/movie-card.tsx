import Link from "next/link";
import { CHANNEL_NAMES, channelOf, generatedPoster, posterFor } from "@/server/catalog-filters";
import type { TitleCard } from "@/server/catalog";
import { FallbackImg } from "./fallback-img";

// Port of movieCard() from frontend/prototype/app.js. Opening a card goes to
// /title/[slug], which the (site)/@modal slot intercepts and shows as a dialog.
export function MovieCard({
  title,
  index,
  watched = false,
  children,
}: {
  title: TitleCard;
  index: number;
  watched?: boolean;
  /** Extra content below the meta line (history time, remove button). */
  children?: React.ReactNode;
}) {
  const href = `/title/${title.slug}`;
  return (
    <article className="movie-card" style={{ "--delay": `${Math.min(index, 11) * 22}ms` } as React.CSSProperties}>
      <Link
        className="poster-link cardImageContainer"
        href={href}
        prefetch={false}
        aria-label={`查看${title.name}详情`}
      >
        {/* Artwork is admin-provided and arbitrary, so next/image remote patterns can't be fixed upfront. */}
        <FallbackImg
          src={posterFor(title, "poster-list")}
          fallback={generatedPoster(title)}
          alt={`${title.name}海报`}
          loading="lazy"
          width={400}
          height={600}
        />
        <span className="poster-index">{String(index + 1).padStart(2, "0")}</span>
        {watched && (
          <span className="watched-badge" title="已看过">
            <span className="material-icons-round" aria-hidden="true">
              done
            </span>
          </span>
        )}
        <span className="poster-overlay">
          <span>
            <span className="material-icons-round" aria-hidden="true">
              info_outline
            </span>
            查看作品详情
          </span>
        </span>
      </Link>
      <Link className="movie-title" href={href} prefetch={false} title={title.name}>
        {title.name}
      </Link>
      <p className="movie-meta">
        <span>{title.year ?? "—"}</span>
        <i />
        <span>
          {CHANNEL_NAMES[channelOf(title)]}
          {title.genres[0] ? ` · ${title.genres[0]}` : ""}
        </span>
      </p>
      {children}
    </article>
  );
}
