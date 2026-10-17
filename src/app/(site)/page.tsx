import { Suspense } from "react";
import Link from "next/link";
import { MovieCard } from "@/components/whale/movie-card";
import { Shelf } from "@/components/whale/shelf";
import { Spotlight } from "@/components/whale/spotlight";
import { getHistory, getSpotlight, getWatchedIds, listShelf } from "@/server/catalog";
import { sizedImage } from "@/server/metadata/images";
import { getUser } from "@/server/session";

// 映集 home ("discover" view): spotlight + shelves.
export default async function HomePage() {
  const [spotlight, movies, tv, anime] = await Promise.all([
    getSpotlight(),
    listShelf("movie"),
    listShelf("tv"),
    listShelf("anime"),
  ]);

  return (
    <>
      {/* Marker for bridge.css: the header floats over the spotlight on the home page. */}
      <span className="page-home" hidden />
      {spotlight.length > 0 && (
        <Spotlight items={spotlight.map((t) => ({ ...t, backdropUrl: sizedImage(t.backdropUrl, "backdrop") }))} />
      )}
      <section id="home-shelves" className="home-shelves" aria-label="影视海报列表">
        <Suspense fallback={null}>
          <HistoryShelf />
        </Suspense>
        {movies.length > 0 && (
          <Shelf id="shelf-movie" title="电影" href="/library?channel=movie">
            {movies.map((t, i) => (
              <MovieCard key={t.id} title={t} index={i} />
            ))}
          </Shelf>
        )}
        {tv.length > 0 && (
          <Shelf id="shelf-tv" title="电视剧" href="/library?channel=tv">
            {tv.map((t, i) => (
              <MovieCard key={t.id} title={t} index={i} />
            ))}
          </Shelf>
        )}
        {anime.length > 0 && (
          <Shelf id="shelf-anime" title="动漫" href="/library?channel=anime">
            {anime.map((t, i) => (
              <MovieCard key={t.id} title={t} index={i} />
            ))}
          </Shelf>
        )}
        {movies.length + tv.length + anime.length === 0 && (
          <div className="empty-state">
            <span className="material-icons-round" aria-hidden="true">
              movie
            </span>
            <h3>片库还是空的</h3>
            <p>管理员可以在后台添加媒体来源、同步文件并发布作品。</p>
            <Link className="btn btn-info" href="/admin">
              前往管理后台
            </Link>
          </div>
        )}
      </section>
    </>
  );
}

async function HistoryShelf() {
  const user = await getUser();
  const [history, watched] = user
    ? await Promise.all([getHistory(user.id, 30), getWatchedIds(user.id)])
    : [[], new Set()];
  return (
    <Shelf id="shelf-history" title="观影历史" href="/history" viewAll>
      {history.length === 0 ? (
        <p className="shelf-empty">
          {user ? (
            "还没有观影记录。播放过的作品会出现在这里。"
          ) : (
            <>
              <Link href="/login">登录</Link>后，播放过的作品会出现在这里。
            </>
          )}
        </p>
      ) : (
        history.map((h, i) => <MovieCard key={h.id} title={h.title} index={i} watched={watched.has(h.titleId)} />)
      )}
    </Shelf>
  );
}
