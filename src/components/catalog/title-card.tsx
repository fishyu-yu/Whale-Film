import Link from "next/link";
import type { TitleCard as TitleCardData } from "@/server/catalog";
import { Artwork } from "./artwork";

export function TitleCard({ title, progress, caption }: { title: TitleCardData; progress?: number; caption?: string }) {
  return (
    <Link href={`/title/${title.slug}`} className="group block w-full" prefetch={false}>
      <div className="relative overflow-hidden rounded-md ring-1 ring-white/5 transition duration-200 group-hover:scale-[1.03] group-hover:ring-primary/60">
        <Artwork src={title.posterUrl} seed={title.slug} label={title.name} />
        {progress != null && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
            <div className="h-full bg-primary" style={{ width: `${Math.min(100, Math.max(2, progress * 100))}%` }} />
          </div>
        )}
      </div>
      <div className="mt-2 space-y-0.5">
        <p className="truncate text-sm font-medium">{title.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          {caption ??
            [title.year, title.type === "SERIES" ? "剧集" : "电影", title.isAnime ? "动漫" : null]
              .filter(Boolean)
              .join(" · ")}
        </p>
      </div>
    </Link>
  );
}
