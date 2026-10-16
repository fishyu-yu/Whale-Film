import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PlayIcon } from "lucide-react";
import { Artwork, gradientFor } from "@/components/catalog/artwork";
import { FavoriteButton } from "@/components/catalog/favorite-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getProgressFor, getTitleBySlug, isFavorite } from "@/server/catalog";
import { getUser } from "@/server/session";

export async function generateMetadata({ params }: PageProps<"/title/[slug]">): Promise<Metadata> {
  const title = await getTitleBySlug((await params).slug);
  return { title: title?.name ?? "未找到", description: title?.overview ?? undefined };
}

export default async function TitlePage({ params }: PageProps<"/title/[slug]">) {
  const { slug } = await params;
  const [title, user] = await Promise.all([getTitleBySlug(slug), getUser()]);
  if (!title) notFound();

  const [favorite, progress] = user
    ? await Promise.all([isFavorite(user.id, title.id), getProgressFor(user.id, title.id)])
    : [false, []];
  const progressBy = new Map(progress.map((p) => [p.mediaKey, p]));
  const playable =
    title.type === "MOVIE"
      ? title._count.files > 0
      : title.seasons.some((s) => s.episodes.some((e) => e._count.files > 0));
  const resumable = progress.some((p) => !p.completed && p.positionSec > 5);

  return (
    <div className="pb-16">
      <section className="relative isolate overflow-hidden">
        <div className="absolute inset-0 -z-10 opacity-60" style={{ backgroundImage: gradientFor(title.slug) }}>
          {title.backdropUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={title.backdropUrl} alt="" className="size-full object-cover" />
          )}
        </div>
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-background via-background/70 to-background/20" />
        <div className="mx-auto flex max-w-screen-xl flex-col gap-8 px-4 pt-16 pb-10 md:flex-row md:px-8 md:pt-24">
          <Artwork
            src={title.posterUrl}
            seed={title.slug}
            label={title.name}
            className="w-40 shrink-0 rounded-lg shadow-2xl md:w-60"
          />
          <div className="space-y-4">
            <h1 className="text-3xl font-bold tracking-tight md:text-5xl">{title.name}</h1>
            {title.originalName && title.originalName !== title.name && (
              <p className="text-muted-foreground">{title.originalName}</p>
            )}
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {title.year && <span>{title.year}</span>}
              <Badge variant="outline">{title.type === "SERIES" ? "剧集" : "电影"}</Badge>
              {title.isAnime && <Badge variant="outline">动漫</Badge>}
              {title.runtimeMin && <span>{title.runtimeMin} 分钟</span>}
              {title.genres.map((g) => (
                <Badge key={g} variant="secondary">
                  {g}
                </Badge>
              ))}
            </div>
            {title.overview && <p className="max-w-3xl leading-relaxed text-foreground/85">{title.overview}</p>}
            <div className="flex flex-wrap gap-3 pt-2">
              {playable ? (
                <Button asChild size="lg">
                  <Link href={`/watch/${title.slug}`}>
                    <PlayIcon /> {resumable ? "继续播放" : "播放"}
                  </Link>
                </Button>
              ) : (
                <Button size="lg" disabled>
                  暂无可播放的文件
                </Button>
              )}
              <FavoriteButton titleId={title.id} initial={favorite} signedIn={!!user} />
            </div>
            {title.credit && <p className="max-w-3xl text-xs text-muted-foreground">来源与版权：{title.credit}</p>}
          </div>
        </div>
      </section>

      {title.type === "SERIES" && (
        <section className="mx-auto max-w-screen-xl space-y-8 px-4 md:px-8">
          {title.seasons.map((season) => (
            <div key={season.id} className="space-y-3">
              <h2 className="text-xl font-semibold">{season.name || `第 ${season.number} 季`}</h2>
              <ol className="divide-y divide-white/5 overflow-hidden rounded-lg border border-white/5">
                {season.episodes.map((ep) => {
                  const p = progressBy.get(ep.id);
                  const available = ep._count.files > 0;
                  const body = (
                    <>
                      <span className="w-8 text-center text-lg text-muted-foreground tabular-nums">{ep.number}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{ep.name || `第 ${ep.number} 集`}</p>
                        {ep.overview && <p className="line-clamp-1 text-sm text-muted-foreground">{ep.overview}</p>}
                        {p?.durationSec ? (
                          <div className="mt-2 h-1 w-40 rounded bg-white/10">
                            <div
                              className="h-full rounded bg-primary"
                              style={{ width: `${p.completed ? 100 : (p.positionSec / p.durationSec) * 100}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                      {available ? (
                        <PlayIcon className="size-4 text-muted-foreground" />
                      ) : (
                        <span className="text-xs text-muted-foreground">未上线</span>
                      )}
                    </>
                  );
                  return (
                    <li key={ep.id}>
                      {available ? (
                        <Link
                          href={`/watch/${title.slug}?e=${ep.id}`}
                          className="flex items-center gap-4 p-4 transition-colors hover:bg-white/5"
                        >
                          {body}
                        </Link>
                      ) : (
                        <div className="flex items-center gap-4 p-4 opacity-50">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
