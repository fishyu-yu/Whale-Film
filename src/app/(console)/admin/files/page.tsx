import Form from "next/form";
import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { mapFile, probeFile } from "@/app/(console)/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { SubmitButton } from "@/components/admin/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { db } from "@/lib/db";
import { formatBytes } from "@/lib/format";
import { confidenceOf, type ParsedMedia } from "@/server/media-parse";
import type { ProbeResult } from "@/server/playback-probe";
import { GLOBAL_ONLY } from "@/server/cloud/access";

export const metadata = { title: "文件索引" };

const selectClass = "h-8 rounded-md border border-input bg-transparent px-2 text-sm [&>option]:bg-popover";

function describe(parsed: unknown) {
  const p = parsed as ParsedMedia | null;
  if (!p) return "—";
  const extra = [p.resolution, p.container].filter(Boolean).join(" ");
  const conf = p.kind === "unknown" ? "" : `，置信度 ${Math.round(confidenceOf(p) * 100)}%`;
  if (p.kind === "movie") return `电影：${p.title}${p.year ? ` (${p.year})` : ""} ${extra}${conf}`;
  if (p.kind === "episode") return `剧集：${p.title} S${p.season}E${p.episode} ${extra}${conf}`;
  return "未识别";
}

function ProbeSummary({ probe }: { probe: ProbeResult | null }) {
  if (!probe) return <span className="text-muted-foreground">未检测</span>;
  const facts = [
    probe.host,
    probe.status != null ? `HTTP ${probe.status}` : null,
    probe.rangeSupported != null ? `Range ${probe.rangeSupported ? "支持" : "不支持"}` : null,
    probe.corsAllowed != null ? `CORS ${probe.corsAllowed ? "允许" : "缺失"}` : null,
    probe.hls ? `HLS ${probe.hls.variants} 路 · 分片 ${probe.hls.segmentStatus ?? "—"}` : null,
  ].filter(Boolean);
  return (
    <span className={probe.ok ? "text-muted-foreground" : "text-destructive"} data-probe-ok={probe.ok}>
      {probe.ok ? "✓ 可播放" : "✗ 有问题"}：{facts.join(" · ")}
      {probe.issues?.length ? `。${probe.issues.join("；")}` : ""}
    </span>
  );
}

export default async function AdminFiles({ searchParams }: PageProps<"/admin/files">) {
  const sp = await searchParams;
  const filter = typeof sp.filter === "string" ? sp.filter : "";
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const sourceId = typeof sp.source === "string" ? sp.source : "";

  const where: Prisma.MediaFileWhereInput = {
    ...(filter === "unmapped" ? { titleId: null, missing: false } : {}),
    ...(filter === "missing" ? { missing: true } : {}),
    ...(filter === "mapped" ? { titleId: { not: null } } : {}),
    ...(filter === "review" ? { matchStatus: "NEEDS_REVIEW" as const, missing: false } : {}),
    ...(q ? { path: { contains: q, mode: "insensitive" } } : {}),
    ...(sourceId ? { sourceId } : {}),
    // Administrators never see files of users' private drives.
    source: GLOBAL_ONLY,
  };

  const [files, sources, titles] = await Promise.all([
    db.mediaFile.findMany({
      where,
      orderBy: { path: "asc" },
      take: 300,
      include: {
        source: { select: { name: true } },
        title: { select: { id: true, name: true } },
        episode: { select: { number: true, season: { select: { number: true } } } },
      },
    }),
    db.mediaSource.findMany({ where: GLOBAL_ONLY, select: { id: true, name: true } }),
    db.title.findMany({
      where: { ownerUserId: null },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        year: true,
        type: true,
        seasons: {
          orderBy: { number: "asc" },
          select: {
            number: true,
            episodes: { orderBy: { number: "asc" }, select: { id: true, number: true, name: true } },
          },
        },
      },
    }),
  ]);

  const options = titles.flatMap((t) =>
    t.type === "MOVIE"
      ? [{ value: `title:${t.id}`, label: `${t.name}${t.year ? ` (${t.year})` : ""}` }]
      : t.seasons.flatMap((s) =>
          s.episodes.map((e) => ({
            value: `episode:${e.id}`,
            label: `${t.name} S${s.number}E${e.number}${e.name ? ` ${e.name}` : ""}`,
          })),
        ),
  );

  return (
    <div>
      <PageHeader title="文件索引" description="同步得到的媒体文件。将文件关联到电影或剧集的某一集后即可播放。" />
      <Form action="/admin/files" className="mb-4 flex flex-wrap gap-2">
        <Input name="q" defaultValue={q} placeholder="按路径搜索" className="w-56" />
        <select
          name="filter"
          defaultValue={filter}
          className="h-9 rounded-md border border-input bg-transparent px-3 text-sm [&>option]:bg-popover"
        >
          <option value="">全部</option>
          <option value="unmapped">未关联</option>
          <option value="mapped">已关联</option>
          <option value="review">待审核</option>
          <option value="missing">不可用</option>
        </select>
        <select
          name="source"
          defaultValue={sourceId}
          className="h-9 rounded-md border border-input bg-transparent px-3 text-sm [&>option]:bg-popover"
        >
          <option value="">全部来源</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <Button type="submit" variant="secondary">
          筛选
        </Button>
      </Form>

      <div className="divide-y divide-white/5 rounded-lg border border-white/5">
        {files.length === 0 && <p className="p-8 text-center text-muted-foreground">没有文件</p>}
        {files.map((f) => {
          const current = f.episodeId ? `episode:${f.episodeId}` : f.titleId ? `title:${f.titleId}` : "";
          return (
            <div key={f.id} className="space-y-2 p-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono text-xs break-all">{f.path}</span>
                {f.missing && <Badge variant="destructive">不可用（UNAVAILABLE）</Badge>}
                <StatusBadge status={f.matchStatus} />
                <span className="text-xs text-muted-foreground">
                  {f.source.name} · {formatBytes(f.size)} · {f.mimeType ?? "未知格式"} · {describe(f.parsed)}
                </span>
              </div>
              <ActionForm action={mapFile.bind(null, f.id)} className="flex flex-wrap items-center gap-2">
                <select name="target" defaultValue={current} className={`${selectClass} max-w-md`} aria-label="关联到">
                  <option value="">（未关联）</option>
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <Input
                  name="priority"
                  type="number"
                  defaultValue={f.priority}
                  className="h-8 w-20"
                  aria-label="优先级"
                  title="数值越小越优先播放"
                />
                <SubmitButton size="sm" variant="secondary">
                  保存
                </SubmitButton>
                {f.title && (
                  <Link href={`/admin/titles/${f.title.id}`} className="text-xs text-muted-foreground underline">
                    {f.title.name}
                    {f.episode ? ` S${f.episode.season.number}E${f.episode.number}` : ""}
                  </Link>
                )}
              </ActionForm>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <ActionForm action={probeFile.bind(null, f.id)}>
                  <SubmitButton size="sm" variant="ghost" disabled={f.missing}>
                    播放检测
                  </SubmitButton>
                </ActionForm>
                <ProbeSummary probe={f.probe as ProbeResult | null} />
              </div>
            </div>
          );
        })}
      </div>
      {files.length === 300 && (
        <p className="mt-2 text-xs text-muted-foreground">仅显示前 300 条，请使用筛选缩小范围。</p>
      )}
    </div>
  );
}
