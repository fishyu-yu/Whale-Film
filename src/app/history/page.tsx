import type { Metadata } from "next";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import { Artwork } from "@/components/catalog/artwork";
import { HistoryRemoveButton } from "@/components/catalog/history-remove-button";
import { formatDuration } from "@/lib/format";
import { getHistory } from "@/server/catalog";
import { requireUser } from "@/server/session";

export const metadata: Metadata = { title: "观看历史" };

export default async function HistoryPage() {
  const user = await requireUser("/history");
  const items = await getHistory(user.id);
  return (
    <div className="mx-auto max-w-screen-lg space-y-6 px-4 py-8 md:px-8">
      <h1 className="text-2xl font-bold tracking-tight md:text-3xl">观看历史</h1>
      {items.length === 0 ? (
        <p className="py-16 text-center text-muted-foreground">还没有观看记录。</p>
      ) : (
        <ul className="divide-y divide-white/5">
          {items.map((p) => (
            <li key={p.id} className="flex items-center gap-4 py-3">
              <Link
                href={`/watch/${p.title.slug}${p.episodeId ? `?e=${p.episodeId}` : ""}`}
                className="flex min-w-0 flex-1 items-center gap-4"
              >
                <Artwork
                  src={p.title.backdropUrl}
                  seed={p.title.slug}
                  label={p.title.name}
                  variant="backdrop"
                  className="w-32 shrink-0 rounded md:w-40 [&_span]:text-sm"
                />
                <div className="min-w-0 space-y-1">
                  <p className="truncate font-medium">{p.title.name}</p>
                  {p.episode && (
                    <p className="truncate text-sm text-muted-foreground">
                      S{p.episode.season.number} · E{p.episode.number} {p.episode.name}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {p.completed
                      ? "已看完"
                      : `看到 ${formatDuration(p.positionSec)}${p.durationSec ? ` / ${formatDuration(p.durationSec)}` : ""}`}
                    {" · "}
                    {formatDistanceToNow(p.updatedAt, { addSuffix: true, locale: zhCN })}
                  </p>
                </div>
              </Link>
              <HistoryRemoveButton id={p.id} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
