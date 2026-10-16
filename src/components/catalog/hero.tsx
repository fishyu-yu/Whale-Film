import Link from "next/link";
import { InfoIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TitleCard } from "@/server/catalog";
import { gradientFor } from "./artwork";

export function Hero({ title }: { title: TitleCard }) {
  return (
    <section className="relative isolate flex min-h-[56vh] items-end overflow-hidden md:min-h-[68vh]">
      <div className="absolute inset-0 -z-10" style={{ backgroundImage: gradientFor(title.slug) }}>
        {title.backdropUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={title.backdropUrl} alt="" className="size-full object-cover" />
        )}
      </div>
      <div className="absolute inset-0 -z-10 bg-gradient-to-t from-background via-background/40 to-transparent" />
      <div className="absolute inset-0 -z-10 bg-gradient-to-r from-background/90 via-background/30 to-transparent" />
      <div className="max-w-2xl space-y-4 px-4 pb-12 md:px-8 md:pb-20">
        <p className="text-xs font-medium tracking-widest text-primary uppercase">最新上线</p>
        <h1 className="text-4xl font-bold tracking-tight md:text-6xl">{title.name}</h1>
        <p className="text-sm text-muted-foreground">
          {[title.year, title.type === "SERIES" ? "剧集" : "电影", ...title.genres.slice(0, 3)]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {title.overview && <p className="line-clamp-3 text-sm text-foreground/80 md:text-base">{title.overview}</p>}
        <div className="flex gap-3 pt-2">
          <Button asChild size="lg">
            <Link href={`/watch/${title.slug}`}>
              <PlayIcon /> 播放
            </Link>
          </Button>
          <Button asChild size="lg" variant="secondary">
            <Link href={`/title/${title.slug}`}>
              <InfoIcon /> 详情
            </Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
