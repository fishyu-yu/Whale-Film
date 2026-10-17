import Link from "next/link";
import {
  reviewConfirm,
  reviewDraft,
  reviewIgnore,
  reviewImport,
  reviewReopen,
  reviewSearch,
} from "@/app/(console)/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { SubmitButton } from "@/components/admin/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { db } from "@/lib/db";
import { formatBytes } from "@/lib/format";
import { groupKey, parsedOf, type StoredCandidates } from "@/server/matching";
import { confidenceOf, REVIEW_THRESHOLD, type ParsedMedia } from "@/server/media-parse";
import { metadataProviders } from "@/server/metadata/registry";
import { isUsable, refKey } from "@/server/metadata/types";
import { GLOBAL_ONLY } from "@/server/cloud/access";

export const metadata = { title: "匹配审核" };

const selectClass = "h-8 rounded-md border border-input bg-transparent px-2 text-sm [&>option]:bg-popover";
const TABS = [
  { key: "NEEDS_REVIEW", label: "待审核" },
  { key: "AUTO_MATCHED", label: "自动匹配（复核）" },
  { key: "IGNORED", label: "已忽略" },
] as const;

const pct = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n * 100)}%`);

function describe(p: ParsedMedia) {
  if (p.kind === "movie") return `电影 · ${p.title}${p.year ? ` (${p.year})` : ""}`;
  if (p.kind === "episode") return `剧集 · ${p.title}`;
  return `未识别 · ${p.title || "—"}`;
}

export default async function MatchingPage({ searchParams }: PageProps<"/admin/matching">) {
  const sp = await searchParams;
  const tab = TABS.find((t) => t.key === sp.tab)?.key ?? "NEEDS_REVIEW";
  const files = await db.mediaFile.findMany({
    where:
      tab === "NEEDS_REVIEW"
        ? {
            source: GLOBAL_ONLY,
            missing: false,
            // Also files whose title was deleted after they were matched.
            OR: [
              { matchStatus: "NEEDS_REVIEW" },
              { titleId: null, matchStatus: { in: ["AUTO_MATCHED", "CONFIRMED", "UNMATCHED"] } },
            ],
          }
        : { matchStatus: tab, missing: false, source: GLOBAL_ONLY },
    orderBy: { path: "asc" },
    take: 1000,
    include: {
      source: { select: { name: true } },
      title: { select: { id: true, name: true, year: true } },
      episode: { select: { number: true, season: { select: { number: true } } } },
    },
  });
  const counts = await db.mediaFile.groupBy({
    by: ["matchStatus"],
    where: { missing: false, source: GLOBAL_ONLY },
    _count: true,
  });
  const providers = metadataProviders().filter((p) => isUsable(p.status()));

  // One card per work: all files that parse to the same title / year / kind.
  const groups = new Map<string, { parsed: ParsedMedia; files: typeof files }>();
  for (const f of files) {
    const parsed = parsedOf(f);
    const key = groupKey(parsed);
    const g = groups.get(key) ?? { parsed, files: [] };
    g.files.push(f);
    groups.set(key, g);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="匹配审核"
        description="同步后无法可靠识别或没有唯一高分候选的文件在这里人工确认。分数仅供参考；作品需要单独发布才会上线。"
      />
      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Button key={t.key} asChild size="sm" variant={t.key === tab ? "default" : "outline"}>
            <Link href={`/admin/matching?tab=${t.key}`}>
              {t.label}（{counts.find((c) => c.matchStatus === t.key)?._count ?? 0}）
            </Link>
          </Button>
        ))}
      </div>

      {groups.size === 0 && <p className="py-10 text-center text-muted-foreground">没有文件。</p>}

      {[...groups.entries()].map(([key, g]) => {
        const fileIds = g.files.map((f) => f.id).join(",");
        const stored = (g.files.find((f) => f.matchCandidates)?.matchCandidates as StoredCandidates | null) ?? null;
        const catalog = stored?.catalog ?? [];
        const meta = g.files
          .map((f) => (f.matchCandidates as StoredCandidates | null)?.metadata)
          .find((m) => m && m.length);
        const conf = Math.min(...g.files.map((f) => confidenceOf(parsedOf(f))));
        const episodes =
          g.parsed.kind === "episode"
            ? g.files
                .map((f) => parsedOf(f))
                .filter((p): p is Extract<ParsedMedia, { kind: "episode" }> => p.kind === "episode")
                .map((p) => `S${p.season}E${p.episode}`)
            : [];
        return (
          <Card key={key} data-testid="match-group">
            <CardHeader className="pb-2">
              <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                {describe(g.parsed)}
                <Badge variant={conf >= REVIEW_THRESHOLD ? "secondary" : "destructive"}>识别置信度 {pct(conf)}</Badge>
                <span className="text-xs font-normal text-muted-foreground">{g.files.length} 个文件</span>
              </CardTitle>
              {episodes.length > 0 && (
                <p className="text-xs text-muted-foreground">{[...new Set(episodes)].join("、")}</p>
              )}
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <ul className="space-y-1">
                {g.files.slice(0, 12).map((f) => {
                  const p = parsedOf(f);
                  return (
                    <li key={f.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs break-all">{f.path}</span>
                      <span className="text-xs text-muted-foreground">
                        {f.source.name} · {formatBytes(f.size)}
                        {p.resolution ? ` · ${p.resolution}` : ""}
                        {p.container ? ` · ${p.container}` : ""}
                      </span>
                      {f.title && (
                        <Link href={`/admin/titles/${f.title.id}`} className="text-xs underline">
                          → {f.title.name}
                          {f.episode ? ` S${f.episode.season.number}E${f.episode.number}` : ""}（{pct(f.matchScore)}）
                        </Link>
                      )}
                    </li>
                  );
                })}
                {g.files.length > 12 && (
                  <li className="text-xs text-muted-foreground">…另有 {g.files.length - 12} 个</li>
                )}
              </ul>

              {tab === "IGNORED" ? (
                <ActionForm action={reviewReopen}>
                  <input type="hidden" name="fileIds" value={fileIds} />
                  <SubmitButton size="sm" variant="outline">
                    放回待审核
                  </SubmitButton>
                </ActionForm>
              ) : (
                <>
                  <div className="space-y-2">
                    <h4 className="font-medium">现有作品候选</h4>
                    {catalog.length === 0 && <p className="text-xs text-muted-foreground">没有相近的现有作品。</p>}
                    {catalog.map((c) => (
                      <ActionForm key={c.id} action={reviewConfirm} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="fileIds" value={fileIds} />
                        <input type="hidden" name="titleId" value={c.id} />
                        <Link href={`/admin/titles/${c.id}`} className="underline">
                          {c.name}
                        </Link>
                        <span className="text-xs text-muted-foreground">
                          {c.originalName ?? ""} {c.year ?? ""} · {c.type === "MOVIE" ? "电影" : "剧集"} · 匹配度{" "}
                          {pct(c.score)}
                        </span>
                        <SubmitButton size="sm" variant="secondary">
                          关联到此作品
                        </SubmitButton>
                      </ActionForm>
                    ))}
                  </div>

                  <div className="space-y-2">
                    <h4 className="font-medium">元数据候选</h4>
                    {providers.length === 0 && (
                      <p className="text-xs text-muted-foreground">
                        没有可用的元数据提供方（TMDB 未配置或未获授权）。可
                        <Link href="/admin/metadata" className="underline">
                          查看状态
                        </Link>
                        。
                      </p>
                    )}
                    {providers.length > 0 && (
                      <ActionForm action={reviewSearch} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="fileIds" value={fileIds} />
                        <select
                          name="provider"
                          defaultValue={providers[0].id}
                          className={selectClass}
                          aria-label="提供方"
                        >
                          {providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.displayName}
                            </option>
                          ))}
                        </select>
                        <Input name="query" defaultValue={g.parsed.title} className="h-8 w-56" aria-label="搜索名称" />
                        <Input
                          name="year"
                          type="number"
                          defaultValue={g.parsed.kind === "movie" ? (g.parsed.year ?? "") : ""}
                          placeholder="年份"
                          className="h-8 w-24"
                          aria-label="年份"
                        />
                        <SubmitButton size="sm" variant="outline">
                          搜索元数据
                        </SubmitButton>
                      </ActionForm>
                    )}
                    {meta?.map((m) => (
                      <ActionForm
                        key={`${m.provider}:${refKey(m.ref)}`}
                        action={reviewImport}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <input type="hidden" name="fileIds" value={fileIds} />
                        <input type="hidden" name="provider" value={m.provider} />
                        <input type="hidden" name="ref" value={refKey(m.ref)} />
                        <Link
                          href={`/admin/metadata/${m.provider}/${m.ref.kind}/${m.ref.id}`}
                          className="underline"
                          target="_blank"
                        >
                          {m.name}
                        </Link>
                        <span className="text-xs text-muted-foreground">
                          {m.originalName ?? ""} {m.year ?? ""} · {m.ref.kind === "movie" ? "电影" : "电视剧"} ·{" "}
                          {m.provider} {m.ref.id} · 匹配度 {pct(m.score)}
                        </span>
                        {m.provider === "tmdb" && (
                          <label className="flex items-center gap-1 text-xs">
                            <input type="checkbox" name="images" className="size-3.5 accent-primary" />
                            使用图片
                          </label>
                        )}
                        <SubmitButton size="sm" variant="secondary">
                          导入资料并关联
                        </SubmitButton>
                      </ActionForm>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-2 border-t border-white/5 pt-3">
                    {g.parsed.kind !== "unknown" && (
                      <ActionForm action={reviewDraft}>
                        <input type="hidden" name="fileIds" value={fileIds} />
                        <SubmitButton size="sm" variant="outline">
                          新建空白草稿并关联
                        </SubmitButton>
                      </ActionForm>
                    )}
                    <ActionForm action={reviewIgnore}>
                      <input type="hidden" name="fileIds" value={fileIds} />
                      <SubmitButton size="sm" variant="ghost">
                        忽略
                      </SubmitButton>
                    </ActionForm>
                    <Button asChild size="sm" variant="ghost">
                      <Link href={`/admin/files?q=${encodeURIComponent(g.files[0].name)}`}>在文件索引中手动关联</Link>
                    </Button>
                    {tab === "AUTO_MATCHED" && <StatusBadge status="AUTO_MATCHED" />}
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        );
      })}
      {files.length === 1000 && <p className="text-xs text-muted-foreground">仅显示前 1000 个文件。</p>}
    </div>
  );
}
