import Link from "next/link";
import { Suspense } from "react";
import { Hero } from "@/components/catalog/hero";
import { TitleCard } from "@/components/catalog/title-card";
import { TitleRail } from "@/components/catalog/title-rail";
import { Button } from "@/components/ui/button";
import { getContinueWatching, getFeatured, listTitles } from "@/server/catalog";
import { getUser } from "@/server/session";

export default async function HomePage() {
  const [featured, latest, movies, series, anime] = await Promise.all([
    getFeatured(),
    listTitles({ take: 20 }),
    listTitles({ type: "MOVIE", take: 20 }),
    listTitles({ type: "SERIES", take: 20 }),
    listTitles({ anime: true, take: 20 }),
  ]);

  if (!featured) {
    return (
      <div className="mx-auto max-w-xl space-y-4 px-4 py-24 text-center">
        <h1 className="text-2xl font-semibold">影视库还是空的</h1>
        <p className="text-muted-foreground">管理员可以在后台添加媒体来源、同步文件并发布影视作品。</p>
        <Button asChild>
          <Link href="/admin">前往管理后台</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-10 pb-12">
      <Hero title={featured} />
      <Suspense fallback={null}>
        <ContinueWatching />
      </Suspense>
      <TitleRail heading="最新上线">
        {latest.map((t) => (
          <TitleCard key={t.id} title={t} />
        ))}
      </TitleRail>
      {movies.length > 0 && (
        <TitleRail heading="电影" href="/movies">
          {movies.map((t) => (
            <TitleCard key={t.id} title={t} />
          ))}
        </TitleRail>
      )}
      {series.length > 0 && (
        <TitleRail heading="剧集" href="/series">
          {series.map((t) => (
            <TitleCard key={t.id} title={t} />
          ))}
        </TitleRail>
      )}
      {anime.length > 0 && (
        <TitleRail heading="动漫" href="/anime">
          {anime.map((t) => (
            <TitleCard key={t.id} title={t} />
          ))}
        </TitleRail>
      )}
    </div>
  );
}

async function ContinueWatching() {
  const user = await getUser();
  if (!user) return null;
  const items = await getContinueWatching(user.id);
  if (items.length === 0) return null;
  return (
    <TitleRail heading="继续观看" href="/history">
      {items.map((p) => (
        <TitleCard
          key={p.id}
          title={p.title}
          progress={p.durationSec ? p.positionSec / p.durationSec : undefined}
          caption={
            p.episode
              ? `S${p.episode.season.number} · E${p.episode.number}${p.episode.name ? ` ${p.episode.name}` : ""}`
              : undefined
          }
        />
      ))}
    </TitleRail>
  );
}
