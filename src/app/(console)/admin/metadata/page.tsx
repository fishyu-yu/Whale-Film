import Form from "next/form";
import Link from "next/link";
import { format } from "date-fns";
import { saveBackupSettingsAction, saveTmdbSettingsAction, startMetadataBatch } from "@/app/(console)/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { AutoRefresh } from "@/components/admin/auto-refresh";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { SubmitButton } from "@/components/admin/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { db } from "@/lib/db";
import { refKey, describeMetadataError, isUsable, type SearchPage } from "@/server/metadata/types";
import { metadataProviders } from "@/server/metadata/providers";
import { getBackupSettings, getTmdbSettings } from "@/server/settings";

export const metadata = { title: "元数据" };

const selectClass = "h-9 rounded-md border border-input bg-transparent px-3 text-sm [&>option]:bg-popover";
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v.trim() : "");

export default async function MetadataPage({ searchParams }: PageProps<"/admin/metadata">) {
  const sp = await searchParams;
  const providers = await metadataProviders();
  const tmdbSettings = await getTmdbSettings();
  const backup = await getBackupSettings();
  const providerId = one(sp.provider) || "tmdb";
  const provider = providers.find((p) => p.id === providerId) ?? providers[0];
  const status = provider.status();
  const q = one(sp.q);
  const id = one(sp.id);
  const kind = (["movie", "tv"].includes(one(sp.kind)) ? one(sp.kind) : "all") as "movie" | "tv" | "all";
  const yearNum = Number(one(sp.year));
  const year = Number.isInteger(yearNum) && yearNum > 1800 ? yearNum : undefined;
  const page = Math.max(1, Number(one(sp.page)) || 1);
  const titleId = one(sp.titleId);

  let results: SearchPage | null = null;
  let error: string | null = null;
  if ((q || id) && isUsable(status)) {
    try {
      results = await provider.search({ query: q, id: id || undefined, kind, year, page });
    } catch (err) {
      error = describeMetadataError(err);
    }
  }

  // Which results are already in the catalog (same provider ref).
  const linked = results?.results.length
    ? await db.title.findMany({
        where: { metadataProvider: provider.id, metadataRef: { in: results.results.map((r) => refKey(r.ref)) } },
        select: { id: true, metadataRef: true },
      })
    : [];
  const linkedBy = new Map(linked.map((t) => [t.metadataRef, t.id]));

  const [linkTarget, jobs, linkedCounts] = await Promise.all([
    titleId ? db.title.findUnique({ where: { id: titleId }, select: { id: true, name: true } }) : null,
    db.metadataSyncJob.findMany({ orderBy: { createdAt: "desc" }, take: 8 }),
    db.title.groupBy({ by: ["metadataProvider"], where: { metadataProvider: { not: null } }, _count: true }),
  ]);
  const busy = jobs.some((j) => j.status === "QUEUED" || j.status === "RUNNING");
  const keep = (extra: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries({ provider: provider.id, q, id, kind, year, titleId, ...extra })) {
      if (v !== undefined && v !== "" && v !== "all") params.set(k, String(v));
    }
    return `/admin/metadata?${params}`;
  };

  return (
    <div className="space-y-6">
      <AutoRefresh active={busy} />
      <PageHeader
        title="影视元数据"
        description="从 TMDB 等元数据提供方搜索作品，预览后导入、关联或更新资料。元数据与视频文件相互独立。"
      />

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {providers.map((p) => {
          const s = p.status();
          const count = linkedCounts.find((c) => c.metadataProvider === p.id)?._count ?? 0;
          return (
            <Card key={p.id} className={p.id === provider.id ? "ring-1 ring-primary/60" : undefined}>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center justify-between gap-2 text-base">
                  <Link href={`/admin/metadata?provider=${p.id}`} className="hover:underline">
                    {p.displayName}
                  </Link>
                  <StatusBadge status={s.state} />
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-sm text-muted-foreground">
                <p>{s.message}</p>
                <p>已关联作品：{count}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>TMDB 设置</CardTitle>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveTmdbSettingsAction} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="token">API 读访问令牌（Read Access Token）</Label>
                <Input
                  id="token"
                  name="token"
                  type="password"
                  autoComplete="off"
                  placeholder={tmdbSettings.token ? "已保存（留空保持不变）" : "在 themoviedb.org/settings/api 获取"}
                />
                <p className="text-xs text-muted-foreground">加密存储在数据库中，只写不读，不会发送到浏览器。</p>
                {tmdbSettings.token && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input type="checkbox" name="clearToken" className="size-4 accent-primary" />
                    清除已保存的令牌
                  </label>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="language">主语言</Label>
                <Input id="language" name="language" defaultValue={tmdbSettings.language ?? "zh-CN"} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="fallbackLanguages">备用语言（逗号分隔，original 表示原语言）</Label>
                <Input
                  id="fallbackLanguages"
                  name="fallbackLanguages"
                  defaultValue={(tmdbSettings.fallbackLanguages ?? ["en-US", "original"]).join(", ")}
                />
              </div>
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor="attributionLogo">TMDB 官方徽标（用于“海报与资料来源”页）</Label>
                <Input
                  id="attributionLogo"
                  name="attributionLogo"
                  defaultValue={tmdbSettings.attributionLogo ?? ""}
                  placeholder="/attribution/tmdb.svg"
                />
              </div>
            </div>
            <div className="flex items-start gap-2">
              <input
                id="commercialLicenseConfirmed"
                name="commercialLicenseConfirmed"
                type="checkbox"
                defaultChecked={tmdbSettings.commercialLicenseConfirmed ?? false}
                className="mt-0.5 size-4 accent-primary"
              />
              <Label htmlFor="commercialLicenseConfirmed" className="leading-snug">
                我已与 TMDB 签署商业使用协议（仅记录确认，不代表自动取得许可；生产环境未勾选时会禁止调用 TMDB）
              </Label>
            </div>
            <SubmitButton>保存 TMDB 设置</SubmitButton>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>备用来源与自动匹配</CardTitle>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveBackupSettingsAction} className="space-y-4">
            <p className="text-sm text-muted-foreground">
              自动匹配顺序：已有作品 → TMDB → TVmaze → Wikidata → OMDb →
              开放电影资料。同步时，目录里匹配不上的文件会依次到这些来源搜索，只有“唯一且高分”的结果才会自动导入为
              <strong>草稿</strong>并关联（不会自动发布，也不会自动导入图片）；拿不准的进入“匹配审核”。
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  name="autoImport"
                  defaultChecked={backup.autoImport ?? true}
                  className="mt-0.5 size-4 accent-primary"
                />
                同步后自动用在线元数据匹配并导入
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  name="tvmazeEnabled"
                  defaultChecked={backup.tvmazeEnabled ?? true}
                  className="mt-0.5 size-4 accent-primary"
                />
                TVmaze（剧集，免费，英文，CC BY-SA）
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  name="wikidataEnabled"
                  defaultChecked={backup.wikidataEnabled ?? true}
                  className="mt-0.5 size-4 accent-primary"
                />
                Wikidata / 维基百科（电影与剧集，免费，有中文，无季集）
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  name="omdbEnabled"
                  defaultChecked={backup.omdbEnabled ?? true}
                  className="mt-0.5 size-4 accent-primary"
                />
                OMDb（需要 API 密钥，英文，商用需付费）
              </label>
            </div>
            <div className="space-y-1.5 md:w-1/2">
              <Label htmlFor="omdbApiKey">OMDb API 密钥</Label>
              <Input
                id="omdbApiKey"
                name="omdbApiKey"
                type="password"
                autoComplete="off"
                placeholder={backup.omdbApiKey ? "已保存（留空保持不变）" : "在 omdbapi.com/apikey.aspx 免费申请"}
              />
              {backup.omdbApiKey && (
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <input type="checkbox" name="clearOmdbKey" className="size-4 accent-primary" />
                  清除已保存的密钥
                </label>
              )}
            </div>
            <SubmitButton>保存备用来源设置</SubmitButton>
          </ActionForm>
        </CardContent>
      </Card>

      {status.state === "BLOCKED_BY_EXTERNAL_AUTHORIZATION" && (
        <Alert variant="destructive">
          <AlertTitle>BLOCKED_BY_EXTERNAL_AUTHORIZATION</AlertTitle>
          <AlertDescription>
            TMDB 的商业使用需要与 TMDB 另行签署书面协议。签署后在上方 TMDB
            设置中勾选确认；该选项只记录授权确认，不代表自动取得许可。
          </AlertDescription>
        </Alert>
      )}
      {status.state === "DEVELOPMENT" && (
        <Alert>
          <AlertTitle>开发模式</AlertTitle>
          <AlertDescription>{status.message}</AlertDescription>
        </Alert>
      )}

      {linkTarget && (
        <Alert>
          <AlertTitle>为《{linkTarget.name}》查找元数据</AlertTitle>
          <AlertDescription>选择结果后可在预览页对比字段并关联到该作品。</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>搜索 {provider.displayName}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Form action="/admin/metadata" className="flex flex-wrap gap-2">
            <input type="hidden" name="provider" value={provider.id} />
            {titleId && <input type="hidden" name="titleId" value={titleId} />}
            <Input name="q" defaultValue={q} placeholder="电影或电视剧名称" className="w-64" aria-label="名称" />
            <select name="kind" defaultValue={kind} className={selectClass} aria-label="类型">
              <option value="all">电影与剧集</option>
              <option value="movie">电影</option>
              <option value="tv">电视剧</option>
            </select>
            <Input
              name="year"
              type="number"
              defaultValue={year ?? ""}
              placeholder="年份"
              className="w-28"
              aria-label="年份"
            />
            <Input
              name="id"
              defaultValue={id}
              placeholder={provider.id === "tmdb" ? "TMDB ID" : "资料 ID"}
              className="w-32"
              aria-label="ID"
            />
            <Button type="submit" disabled={!isUsable(status)}>
              搜索
            </Button>
          </Form>

          {error && (
            <Alert variant="destructive">
              <AlertTitle>搜索失败</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {results && results.results.length === 0 && <p className="text-sm text-muted-foreground">没有找到结果。</p>}
          {results && results.results.length > 0 && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" data-testid="metadata-results">
              {results.results.map((r) => {
                const existing = linkedBy.get(refKey(r.ref));
                const href = `/admin/metadata/${provider.id}/${r.ref.kind}/${r.ref.id}${titleId ? `?titleId=${titleId}` : ""}`;
                return (
                  <Link
                    key={refKey(r.ref)}
                    href={href}
                    className="group overflow-hidden rounded-lg border border-white/5 transition-colors hover:bg-white/5"
                  >
                    <div className="aspect-[2/3] bg-muted">
                      {r.posterUrl ? (
                        // Admin-only preview of provider artwork (hotlinked, not stored).
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={r.posterUrl} alt="" loading="lazy" className="size-full object-cover" />
                      ) : (
                        <div className="flex size-full items-center justify-center text-xs text-muted-foreground">
                          无海报
                        </div>
                      )}
                    </div>
                    <div className="space-y-1 p-2 text-sm">
                      <p className="font-medium group-hover:underline">{r.name}</p>
                      {r.originalName && r.originalName !== r.name && (
                        <p className="text-xs text-muted-foreground">{r.originalName}</p>
                      )}
                      <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                        <Badge variant="outline">{r.ref.kind === "movie" ? "电影" : "电视剧"}</Badge>
                        {r.year ?? "—"}
                        {r.rating != null && <span>· ★ {r.rating}</span>}
                      </p>
                      {r.genres.length > 0 && <p className="text-xs text-muted-foreground">{r.genres.join(" / ")}</p>}
                      <p className="text-xs text-muted-foreground">
                        {provider.id === "tmdb" ? "TMDB ID" : "ID"}：{r.ref.id}
                      </p>
                      {existing && <Badge>已导入</Badge>}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
          {results && results.totalPages > 1 && (
            <div className="flex items-center gap-2 text-sm">
              {page > 1 && (
                <Button asChild variant="outline" size="sm">
                  <Link href={keep({ page: page - 1 })}>上一页</Link>
                </Button>
              )}
              <span className="text-muted-foreground">
                第 {page} / {results.totalPages} 页
              </span>
              {page < results.totalPages && (
                <Button asChild variant="outline" size="sm">
                  <Link href={keep({ page: page + 1 })}>下一页</Link>
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>批量更新已关联作品</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            重新获取资料并按字段策略合并：管理员修改过的字段保持不变，空值不会覆盖已有内容，季与剧集只增不删，文件关联不受影响。
          </p>
          <ActionForm action={startMetadataBatch} className="flex flex-wrap items-center gap-2">
            <select name="provider" defaultValue={provider.id} className={selectClass} aria-label="提供方">
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
            </select>
            <select name="status" defaultValue="" className={selectClass} aria-label="范围">
              <option value="">全部状态</option>
              <option value="PUBLISHED">已发布</option>
              <option value="DRAFT">草稿</option>
              <option value="ARCHIVED">已下架</option>
            </select>
            <SubmitButton variant="secondary" disabled={busy}>
              {busy ? "更新中…" : "开始批量更新"}
            </SubmitButton>
          </ActionForm>
          <div className="space-y-2 text-sm">
            {jobs.length === 0 && <p className="text-muted-foreground">暂无批量任务。</p>}
            {jobs.map((j) => {
              const errors = (j.errors as { titleId: string; name: string; error: string }[]) ?? [];
              return (
                <div key={j.id} className="space-y-1 rounded-md border border-white/5 p-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <StatusBadge status={j.status} />
                    <span>
                      {j.provider} · 共 {j.total} · 成功 {j.succeeded} · 失败 {j.failed}
                    </span>
                    <span className="text-xs text-muted-foreground">{format(j.createdAt, "yyyy-MM-dd HH:mm")}</span>
                  </div>
                  {j.error && <p className="text-xs text-destructive">{j.error}</p>}
                  {errors.slice(0, 5).map((e) => (
                    <p key={e.titleId} className="text-xs text-destructive">
                      <Link href={`/admin/titles/${e.titleId}`} className="underline">
                        {e.name}
                      </Link>
                      ：{e.error}
                    </p>
                  ))}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
