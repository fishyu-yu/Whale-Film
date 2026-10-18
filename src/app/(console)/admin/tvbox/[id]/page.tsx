import Link from "next/link";
import { notFound } from "next/navigation";
import { formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { SubmitButton } from "@/components/admin/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";
import { siteSupport } from "@/server/tvbox/config";
import { getTvboxSettings } from "@/server/tvbox/service";
import {
  deleteConfigAction,
  refreshConfigAction,
  rollbackConfigAction,
  testSiteAction,
  toggleConfigAction,
  toggleSiteAction,
  updateConfigAction,
} from "../actions";

export const metadata = { title: "TVBox 配置" };

const ago = (d: Date | null) => (d ? formatDistanceToNow(d, { addSuffix: true, locale: zhCN }) : "从未");
const SUPPORT_VARIANT = { supported: "default", spider: "secondary", unsupported: "outline" } as const;

export default async function TvboxConfigPage({ params }: PageProps<"/admin/tvbox/[id]">) {
  const { id } = await params;
  // The admin console only manages GLOBAL configs; PRIVATE ones belong to their owners.
  const config = await db.tvboxConfig.findFirst({
    where: { id, scope: "GLOBAL" },
    include: {
      sites: { orderBy: { name: "asc" }, include: { _count: { select: { resources: true } } } },
      versions: {
        orderBy: { version: "desc" },
        take: 12,
        select: { version: true, ok: true, error: true, siteCount: true, createdAt: true },
      },
    },
  });
  if (!config) notFound();
  const current = await db.tvboxConfigVersion.findUnique({
    where: { configId_version: { configId: id, version: config.currentVersion } },
  });
  const logs = await db.tvboxHealthLog.findMany({
    where: { site: { configId: id } },
    orderBy: { createdAt: "desc" },
    take: 15,
    include: { site: { select: { name: true } } },
  });
  const settings = await getTvboxSettings();
  const usable = config.sites.filter(
    (s) => siteSupport(s).status === "supported" || (s.type === 3 && !!settings.spiderHostUrl),
  );
  const meta = config.meta as {
    parses?: unknown[];
    flags?: string[];
    warnings?: string[];
    extra?: Record<string, unknown>;
    format?: string;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={config.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge variant={config.enabled ? "default" : "outline"}>{config.enabled ? "已启用" : "已停用"}</Badge>v
            {config.currentVersion} · {meta.format?.toUpperCase()} · 最近同步 {ago(config.lastSyncedAt)}
            {config.sourceUrl && <span className="font-mono text-xs break-all">{config.sourceUrl}</span>}
          </span>
        }
        actions={
          <>
            {config.sourceUrl && (
              <ActionForm action={refreshConfigAction.bind(null, id)}>
                <SubmitButton variant="secondary">刷新配置</SubmitButton>
              </ActionForm>
            )}
            <ActionForm action={toggleConfigAction.bind(null, id)}>
              <SubmitButton variant="outline">{config.enabled ? "停用" : "启用"}</SubmitButton>
            </ActionForm>
            <ActionForm action={deleteConfigAction.bind(null, id)}>
              <SubmitButton
                variant="destructive"
                confirm="删除该配置？其站点加入影视库的播放源会停止播放，观看记录和收藏会保留。"
              >
                删除
              </SubmitButton>
            </ActionForm>
          </>
        }
      />

      {config.lastError && (
        <Alert variant="destructive">
          <AlertTitle>最近一次同步失败，仍在使用版本 {config.currentVersion}</AlertTitle>
          <AlertDescription>{config.lastError}</AlertDescription>
        </Alert>
      )}
      {usable.length === 0 && (
        <Alert variant="destructive">
          <AlertTitle>这份配置里没有当前可用的站点</AlertTitle>
          <AlertDescription>
            {config.sites.length} 个站点全部是 Spider/JAR（type 3）。Whale-Film 不会在主进程里运行第三方
            JAR，需要先部署隔离的 Spider 宿主并在“影视源管理 → 系统设置”填写地址，见 docs/internal/tvbox-architecture.md
            §7。其余站点类型（XML / JSON）不受影响。
          </AlertDescription>
        </Alert>
      )}
      {meta.warnings && meta.warnings.length > 0 && (
        <Alert>
          <AlertTitle>导入提示</AlertTitle>
          <AlertDescription>{meta.warnings.slice(0, 8).join("；")}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>站点（{config.sites.length}）</CardTitle>
          <CardDescription>
            HTTP 类型（XML / JSON）可直接使用；Spider/JAR 站点需要隔离的 Spider 宿主，目前保持不可用，不会影响其他站点。
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>站点</TableHead>
                <TableHead>类型 / 支持状态</TableHead>
                <TableHead>延迟 / 最近错误</TableHead>
                <TableHead>测试</TableHead>
                <TableHead>启用</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {config.sites.map((s) => {
                const support = siteSupport(s);
                return (
                  <TableRow key={s.id}>
                    <TableCell>
                      <div className="font-medium">{s.name}</div>
                      <div className="font-mono text-xs break-all text-muted-foreground">
                        {s.key} · {s.api}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {s.searchable ? "可搜索" : "不可搜索"}
                        {s.hidden && " · 配置中隐藏"}
                        {s._count.resources > 0 && ` · ${s._count.resources} 个已入库资源`}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={SUPPORT_VARIANT[support.status]}>type {s.type}</Badge>
                      <div className="mt-1 text-xs text-muted-foreground">{support.label}</div>
                    </TableCell>
                    <TableCell className="text-xs">
                      {s.lastLatencyMs != null ? `${s.lastLatencyMs} ms · ${ago(s.lastCheckedAt)}` : "未测试"}
                      {s.lastError && <div className="max-w-64 text-destructive">{s.lastError}</div>}
                    </TableCell>
                    <TableCell>
                      {support.status === "supported" && (
                        <div className="flex flex-wrap gap-1">
                          {(
                            [
                              ["categories", "分类"],
                              ["search", "搜索"],
                              ["detail", "详情"],
                              ["play", "播放"],
                            ] as const
                          ).map(([c, label]) => (
                            <ActionForm key={c} action={testSiteAction.bind(null, s.id, c)}>
                              <SubmitButton size="sm" variant="outline">
                                {label}
                              </SubmitButton>
                            </ActionForm>
                          ))}
                          <Link
                            href={`/admin/tvbox/browse?site=${s.id}`}
                            className="self-center px-1 text-xs underline"
                          >
                            浏览
                          </Link>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <ActionForm action={toggleSiteAction.bind(null, s.id)}>
                        <SubmitButton
                          size="sm"
                          variant={s.enabled ? "secondary" : "outline"}
                          disabled={!s.enabled && support.status !== "supported"}
                        >
                          {s.enabled ? "已启用" : "已禁用"}
                        </SubmitButton>
                      </ActionForm>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>设置</CardTitle>
          </CardHeader>
          <CardContent>
            <ActionForm action={updateConfigAction.bind(null, id)} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="name">名称</Label>
                <Input id="name" name="name" defaultValue={config.name} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="refreshIntervalMin">自动刷新间隔（分钟，留空 = 使用全局设置）</Label>
                <Input
                  id="refreshIntervalMin"
                  name="refreshIntervalMin"
                  type="number"
                  min={5}
                  defaultValue={config.refreshIntervalMin ?? ""}
                  disabled={!config.sourceUrl}
                />
              </div>
              <SubmitButton>保存</SubmitButton>
            </ActionForm>
            <p className="mt-4 text-xs text-muted-foreground">
              解析器 {meta.parses?.length ?? 0} 个 · 标记 {meta.flags?.length ?? 0} 个 · 保留的其他字段：
              {Object.keys(meta.extra ?? {}).join("、") || "无"}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>版本记录</CardTitle>
            <CardDescription>失败的更新不会替换当前版本；成功的版本可回滚。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {config.versions.map((v) => (
              <div key={v.version} className="flex items-center justify-between gap-2">
                <span>
                  v{v.version} {v.version === config.currentVersion && <Badge>当前</Badge>}{" "}
                  {!v.ok && <Badge variant="destructive">失败</Badge>}
                  <span className="ml-2 text-xs text-muted-foreground">
                    {ago(v.createdAt)} · {v.ok ? `${v.siteCount} 个站点` : v.error}
                  </span>
                </span>
                {v.ok && v.version !== config.currentVersion && (
                  <ActionForm action={rollbackConfigAction.bind(null, id, v.version)}>
                    <SubmitButton size="sm" variant="outline" confirm={`回滚到版本 ${v.version}？`}>
                      回滚
                    </SubmitButton>
                  </ActionForm>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>最近检测记录</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          {logs.length === 0 && <p className="text-muted-foreground">暂无记录。使用站点列表中的“测试”按钮生成。</p>}
          {logs.map((l) => (
            <div key={l.id} className="flex flex-wrap gap-2">
              <Badge variant={l.ok ? "default" : "destructive"}>{l.ok ? "成功" : "失败"}</Badge>
              <span>
                {l.site.name} · {l.check} · {l.latencyMs} ms
              </span>
              <span className="text-muted-foreground">{l.message}</span>
              <span className="text-xs text-muted-foreground">{ago(l.createdAt)}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>原始配置</CardTitle>
        </CardHeader>
        <CardContent>
          <details>
            <summary className="cursor-pointer text-sm">查看当前版本的原始内容</summary>
            <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-black/30 p-3 text-xs">
              {(current?.raw ?? "").slice(0, 100_000)}
            </pre>
          </details>
        </CardContent>
      </Card>
    </div>
  );
}
