import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";
import { metadataProviders } from "@/server/metadata/registry";
import { PROVIDERS } from "@/server/providers/registry";
import { GLOBAL_ONLY } from "@/server/cloud/access";

export const metadata = { title: "媒体提供方" };

const ago = (d: Date | null | undefined) => (d ? formatDistanceToNow(d, { addSuffix: true, locale: zhCN }) : "从未");
const yes = (v: boolean) => (v ? "是" : "否");
const AUTH_LABEL = { none: "无需授权", credentials: "服务端凭证（加密存储）", oauth: "官方 OAuth 授权" } as const;

export default async function ProvidersPage() {
  const sources = await db.mediaSource.findMany({
    where: GLOBAL_ONLY,
    orderBy: { createdAt: "asc" },
    include: {
      _count: { select: { files: { where: { missing: false } } } },
      syncJobs: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  const unavailable = await db.mediaFile.groupBy({
    by: ["sourceId"],
    where: { missing: true, source: GLOBAL_ONLY },
    _count: true,
  });

  return (
    <div className="space-y-8">
      <PageHeader
        title="媒体提供方"
        description="管理员统一配置媒体来源，用户无需绑定自己的网盘。凭证只在服务端加密保存，不会发送到浏览器。"
        actions={
          <Button asChild>
            <Link href="/admin/sources/new">新增来源</Link>
          </Button>
        }
      />

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">可用的媒体提供方</h2>
        <div className="grid gap-3 md:grid-cols-3">
          {PROVIDERS.filter((p) => !p.hidden).map((p) => {
            const c = p.capabilities;
            const state = c.supported ? "READY" : c.authorizationRequired ? "AUTHORIZATION_REQUIRED" : "UNSUPPORTED";
            return (
              <Card key={p.id} data-provider={p.id}>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center justify-between gap-2 text-base">
                    {p.displayName}
                    <StatusBadge status={state} />
                  </CardTitle>
                  <CardDescription>{p.description}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-1 text-sm text-muted-foreground">
                  <p>授权方式：{AUTH_LABEL[c.authorization]}</p>
                  <p>
                    列出文件：{yes(c.listFiles)} · 浏览器播放：{yes(c.playback)} · 临时地址：{yes(c.expiringUrls)}
                  </p>
                  {c.note && <p className="text-xs">{c.note}</p>}
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">已配置的连接</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>名称</TableHead>
              <TableHead>提供方</TableHead>
              <TableHead>授权 / 健康</TableHead>
              <TableHead>同步根目录</TableHead>
              <TableHead>文件</TableHead>
              <TableHead>最近同步</TableHead>
              <TableHead>定时</TableHead>
              <TableHead>播放 / 列举</TableHead>
              <TableHead>上次错误</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sources.map((s) => {
              const def = PROVIDERS.find((p) => p.id === s.provider);
              const last = s.syncJobs[0];
              const lastError = last?.status === "FAILED" ? last.error : s.status === "ERROR" ? s.statusMessage : null;
              const gone = unavailable.find((u) => u.sourceId === s.id)?._count ?? 0;
              return (
                <TableRow key={s.id}>
                  <TableCell>
                    <Link href={`/admin/sources/${s.id}`} className="font-medium hover:underline">
                      {s.name}
                    </Link>
                    {!s.enabled && <span className="ml-2 text-xs text-muted-foreground">已停用</span>}
                  </TableCell>
                  <TableCell>{def?.displayName ?? s.provider}</TableCell>
                  <TableCell>
                    <StatusBadge status={s.status} />
                    <p className="text-xs text-muted-foreground">验证 {ago(s.lastValidatedAt)}</p>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{s.rootPath || "/"}</TableCell>
                  <TableCell className="tabular-nums">
                    <Link href={`/admin/files?source=${s.id}`} className="hover:underline">
                      {s._count.files}
                    </Link>
                    {gone > 0 && (
                      <Link
                        href={`/admin/files?source=${s.id}&filter=missing`}
                        className="ml-1 text-xs text-destructive"
                      >
                        （{gone} 不可用）
                      </Link>
                    )}
                  </TableCell>
                  <TableCell className="text-xs">{ago(s.lastSyncedAt)}</TableCell>
                  <TableCell className="text-xs">
                    {s.syncIntervalMin ? `每 ${s.syncIntervalMin} 分钟` : "手动"}
                  </TableCell>
                  <TableCell className="text-xs">
                    {def ? `${yes(def.capabilities.playback)} / ${yes(def.capabilities.listFiles)}` : "—"}
                  </TableCell>
                  <TableCell className="max-w-xs truncate text-xs text-destructive" title={lastError ?? undefined}>
                    {lastError ?? "—"}
                  </TableCell>
                </TableRow>
              );
            })}
            {sources.length === 0 && (
              <TableRow>
                <TableCell colSpan={9} className="py-10 text-center text-muted-foreground">
                  尚未配置媒体来源
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">元数据提供方</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {metadataProviders().map((p) => {
            const s = p.status();
            return (
              <Card key={p.id}>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center justify-between gap-2 text-base">
                    {p.displayName}
                    <StatusBadge status={s.state} />
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-sm text-muted-foreground">
                  <p>{s.message}</p>
                  <Link href={`/admin/metadata?provider=${p.id}`} className="underline">
                    打开元数据搜索
                  </Link>
                </CardContent>
              </Card>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          元数据（名称、简介、海报）与媒体文件相互独立：更新元数据不会影响文件关联，文件不可用也不会删除作品资料。
        </p>
      </section>
    </div>
  );
}
