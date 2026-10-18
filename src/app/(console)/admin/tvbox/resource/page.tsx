import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { SubmitButton } from "@/components/admin/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { db } from "@/lib/db";
import { metadataProviders } from "@/server/metadata/providers";
import { requireAdmin } from "@/server/session";
import { suggestMatches } from "@/server/tvbox/match";
import { analyzePlayUrl } from "@/server/tvbox/playback";
import { clientFor, type SiteRow } from "@/server/tvbox/service-core";
import { getTvboxSettings } from "@/server/tvbox/service";
import type { VodDetail } from "@/server/tvbox/types";
import { linkResourceAction, setOfflineAction, toggleLineAction } from "../actions";

export const metadata = { title: "站点影片" };

const KIND_LABEL = {
  direct: ["可直接播放", "default"],
  hls: ["HLS", "default"],
  "needs-parser": ["需解析接口", "secondary"],
  "needs-auth": ["网盘分享（不可播）", "outline"],
  unsupported: ["浏览器不支持", "outline"],
} as const;

export default async function ResourcePage({ searchParams }: PageProps<"/admin/tvbox/resource">) {
  await requireAdmin();
  const sp = await searchParams;
  const siteId = typeof sp.site === "string" ? sp.site : "";
  const vodId = typeof sp.vod === "string" ? sp.vod : "";
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const site = await db.tvboxSite.findFirst({
    where: { id: siteId, config: { scope: "GLOBAL" } },
    include: { config: true },
  });
  if (!site || !vodId) notFound();

  let detail: VodDetail | null = null;
  let error: string | null = null;
  try {
    detail = await clientFor(site as SiteRow, await getTvboxSettings()).detail(vodId);
  } catch (e) {
    error = (e as Error).message;
  }
  const resource = await db.tvboxResource.findUnique({
    where: { siteId_vodId: { siteId, vodId } },
    include: {
      title: { select: { id: true, name: true, status: true, year: true } },
      lines: { orderBy: { position: "asc" }, include: { episodes: { orderBy: { index: "asc" } } } },
    },
  });
  const suggestions = detail
    ? await suggestMatches(db, await metadataProviders(), detail, detail, q || undefined)
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={detail?.name ?? "站点影片"}
        description={
          detail ? [detail.year, detail.typeName, detail.area, site.name].filter(Boolean).join(" · ") : site.name
        }
        actions={
          resource && (
            <ActionForm action={setOfflineAction.bind(null, resource.id, !resource.offline)}>
              <SubmitButton
                variant={resource.offline ? "secondary" : "destructive"}
                confirm={resource.offline ? undefined : "下架后该影片的 TVBox 播放源将停止播放，映射和观看记录保留。"}
              >
                {resource.offline ? "重新上架" : "资源下架"}
              </SubmitButton>
            </ActionForm>
          )
        }
      />
      {error && (
        <Alert variant="destructive">
          <AlertTitle>获取详情失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {resource?.title && (
        <Alert>
          <AlertTitle>
            已关联作品：
            <Link href={`/admin/titles/${resource.title.id}`} className="underline">
              {resource.title.name}
            </Link>
          </AlertTitle>
          <AlertDescription>
            <StatusBadge status={resource.title.status} /> {resource.offline && <Badge variant="outline">已下架</Badge>}{" "}
            再次关联会同步最新的线路和剧集，并保留观看记录。
          </AlertDescription>
        </Alert>
      )}

      {detail && suggestions && (
        <Card>
          <CardHeader>
            <CardTitle>关联到影视库 / TMDB</CardTitle>
            <CardDescription>选择已有作品，或从元数据提供方（TMDB 优先）导入为草稿作品。不会自动关联。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form method="get" className="flex gap-2 text-sm">
              <input type="hidden" name="site" value={siteId} />
              <input type="hidden" name="vod" value={vodId} />
              <input
                name="q"
                defaultValue={q}
                placeholder="换个名字重新匹配"
                className="h-9 w-64 rounded-md border bg-transparent px-3"
              />
              <button className="rounded-md border px-3">重新匹配</button>
            </form>
            <ActionForm action={linkResourceAction.bind(null, siteId, vodId)} className="space-y-3">
              <div className="space-y-2">
                {suggestions.catalog.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="target"
                      value={`title:${c.id}`}
                      defaultChecked={suggestions.best?.kind === "catalog" && suggestions.best.id === c.id}
                    />
                    <span>
                      影视库：{c.name}
                      {c.year ? `（${c.year}）` : ""}
                    </span>
                    <StatusBadge status={c.status} />
                    <span className="text-xs text-muted-foreground">匹配度 {Math.round(c.score * 100)}%</span>
                  </label>
                ))}
                {suggestions.metadata.map((m) => (
                  <label key={`${m.provider}:${m.ref.kind}:${m.ref.id}`} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="target"
                      value={`meta:${m.provider}|${m.ref.kind}:${m.ref.id}`}
                      defaultChecked={
                        suggestions.best?.kind === "metadata" &&
                        suggestions.best.ref.id === m.ref.id &&
                        suggestions.best.provider === m.provider
                      }
                    />
                    <span>
                      {m.provider.toUpperCase()}：{m.name}
                      {m.originalName && m.originalName !== m.name ? ` / ${m.originalName}` : ""}
                      {m.year ? `（${m.year}）` : ""}
                    </span>
                    <span className="text-xs text-muted-foreground">匹配度 {Math.round(m.score * 100)}%</span>
                  </label>
                ))}
                {suggestions.catalog.length === 0 && suggestions.metadata.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    没有找到候选。可换个名字重新匹配，或先在“影视作品”里新建作品。
                  </p>
                )}
              </div>
              <SubmitButton disabled={suggestions.catalog.length + suggestions.metadata.length === 0}>
                关联并加入影视库
              </SubmitButton>
            </ActionForm>
          </CardContent>
        </Card>
      )}

      {detail && (
        <Card>
          <CardHeader>
            <CardTitle>线路与剧集（{detail.lines.length} 条线路）</CardTitle>
            <CardDescription>站点原始数据。只有“可直接播放 / HLS / 需解析接口”的条目会进入影视库。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {detail.lines.length === 0 && <p className="text-sm text-muted-foreground">站点没有返回播放线路。</p>}
            {detail.lines.map((line) => {
              const row = resource?.lines.find((l) => l.name === line.name);
              return (
                <div key={line.name} className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {line.name}{" "}
                    <span className="text-xs font-normal text-muted-foreground">{line.episodes.length} 集</span>
                    {row && (
                      <ActionForm action={toggleLineAction.bind(null, row.id)}>
                        <SubmitButton size="sm" variant="outline">
                          {row.enabled ? "停用线路" : "启用线路"}
                        </SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {line.episodes.slice(0, 60).map((ep) => {
                      const [label, variant] = KIND_LABEL[analyzePlayUrl(ep.url).kind];
                      return (
                        <Badge key={ep.index} variant={variant} title={label}>
                          {ep.name}
                        </Badge>
                      );
                    })}
                    {line.episodes.length > 60 && (
                      <span className="text-xs text-muted-foreground">… 共 {line.episodes.length} 集</span>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
