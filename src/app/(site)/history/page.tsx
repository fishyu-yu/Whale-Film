import type { Metadata } from "next";
import Link from "next/link";
import { ClearHistoryButton, RemoveRecordButton } from "@/components/whale/history-controls";
import { MovieCard } from "@/components/whale/movie-card";
import { formatDuration } from "@/lib/format";
import { getHistory } from "@/server/catalog";
import { getUser } from "@/server/session";

export const metadata: Metadata = { title: "观影历史" };

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Shanghai",
});

export default async function HistoryPage() {
  const user = await getUser();
  const history = user ? await getHistory(user.id) : [];

  return (
    <section className="library" id="library" aria-labelledby="library-title">
      <div className="section-heading">
        <div>
          <div className="overline" id="section-kicker">
            YOUR PERSONAL FILM DIARY
          </div>
          <h2 id="library-title">
            我的观影历史<span className="heading-dot">.</span>
          </h2>
          <p id="section-description">你观看过的作品都会留在这里。</p>
        </div>
        <span className="collection-note" id="collection-note">
          你的观影记忆，留在这里
        </span>
      </div>

      <div className="results-bar">
        <p id="results-count" aria-live="polite">
          共 <strong>{history.length}</strong> 部看过的作品
        </p>
        {history.length > 0 && (
          <div className="history-actions" id="history-actions">
            <ClearHistoryButton />
          </div>
        )}
      </div>

      {history.length > 0 ? (
        <div className="movie-grid" id="movie-grid">
          {history.map((h, i) => (
            <MovieCard key={h.id} title={h.title} index={i} watched>
              <p className="movie-time">
                {timeFormat.format(h.updatedAt)} ·{" "}
                {h.completed
                  ? "已看完"
                  : `看到 ${formatDuration(h.positionSec)}${h.episode ? `（S${h.episode.season.number}E${h.episode.number}）` : ""}`}
              </p>
              <RemoveRecordButton titleId={h.titleId} name={h.title.name} />
            </MovieCard>
          ))}
        </div>
      ) : (
        <div className="empty-state" id="empty-state">
          <span className="material-icons-round" aria-hidden="true">
            history
          </span>
          <h3>把喜欢的故事，留在记忆里</h3>
          <p>
            {user ? "播放过的作品会自动出现在这里。" : "登录后，播放过的作品会自动出现在这里，并在不同设备间同步。"}
          </p>
          {user ? (
            <Link className="btn btn-info" href="/">
              去发现好作品 ↗
            </Link>
          ) : (
            <Link className="btn btn-play" href="/login?next=%2Fhistory">
              登录
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
