import type { Metadata } from "next";
import Link from "next/link";
import { MovieCard } from "@/components/whale/movie-card";
import { getFavorites, getWatchedIds } from "@/server/catalog";
import { getUser } from "@/server/session";

export const metadata: Metadata = { title: "我的收藏" };

export default async function FavoritesPage() {
  const user = await getUser();
  const [titles, watched] = user
    ? await Promise.all([getFavorites(user.id), getWatchedIds(user.id)])
    : [[], new Set<string>()];

  return (
    <section className="library" id="library" aria-labelledby="library-title">
      <div className="section-heading">
        <div>
          <div className="overline">YOUR COLLECTION</div>
          <h2 id="library-title">
            我的收藏<span className="heading-dot">.</span>
          </h2>
          <p id="section-description">想看和喜欢的作品，都收在这里。</p>
        </div>
      </div>
      <div className="results-bar">
        <p id="results-count" aria-live="polite">
          共 <strong>{titles.length}</strong> 部收藏
        </p>
      </div>
      {titles.length > 0 ? (
        <div className="movie-grid" id="movie-grid">
          {titles.map((t, i) => (
            <MovieCard key={t.id} title={t} index={i} watched={watched.has(t.id)} />
          ))}
        </div>
      ) : (
        <div className="empty-state" id="empty-state">
          <span className="material-icons-round" aria-hidden="true">
            favorite_border
          </span>
          <h3>{user ? "还没有收藏任何作品" : "登录后即可收藏作品"}</h3>
          <p>在作品详情里点击“收藏”，它就会出现在这里。</p>
          {user ? (
            <Link className="btn btn-info" href="/library">
              去片库看看 ↗
            </Link>
          ) : (
            <Link className="btn btn-play" href="/login?next=%2Ffavorites">
              登录
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
