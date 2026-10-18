import Link from "next/link";
import { notFound } from "next/navigation";
import { formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import {
  autoMatch,
  deleteSource,
  disconnectSource,
  resumeSync,
  startSync,
  testSource,
  updateSource,
} from "@/app/(console)/admin/actions";
import { ActionForm } from "@/components/admin/action-form";
import { AutoRefresh } from "@/components/admin/auto-refresh";
import { PageHeader } from "@/components/admin/page-header";
import { QuarkLogin } from "@/components/admin/quark-login";
import { ProviderFields } from "@/components/admin/provider-fields";
import { StatusBadge } from "@/components/admin/status-badge";
import { SubmitButton } from "@/components/admin/submit-button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { db } from "@/lib/db";
import { getProviderDefinition } from "@/server/providers/registry";

export const metadata = { title: "媒体来源" };

const ago = (d: Date | null) => (d ? formatDistanceToNow(d, { addSuffix: true, locale: zhCN }) : "从未");

export default async function SourceDetail({ params }: PageProps<"/admin/sources/[id]">) {
  const { id } = await params;
  const source = await db.mediaSource.findUnique({
    where: { id },
    include: {
      syncJobs: { orderBy: { createdAt: "desc" }, take: 10 },
      _count: { select: { files: { where: { missing: false } } } },
    },
  });
  if (!source) notFound();
  const def = getProviderDefinition(source.provider);
  const caps = def.capabilities;
  const busy = source.syncJobs.some((j) => j.status === "QUEUED" || j.status === "RUNNING");
  const [unmapped, review, unavailable] = await Promise.all([
    db.mediaFile.count({ where: { sourceId: id, titleId: null, missing: false } }),
    db.mediaFile.count({ where: { sourceId: id, matchStatus: "NEEDS_REVIEW", missing: false } }),
    db.mediaFile.count({ where: { sourceId: id, missing: true } }),
  ]);

  return (
    <div className="space-y-6">
      <AutoRefresh active={busy} />
      <PageHeader
        title={source.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {def.displayName} <StatusBadge status={source.status} />
            {source.statusMessage && <span>{source.statusMessage}</span>}
          </span>
        }
        actions={
          <>
            <form action={testSource.bind(null, source.id)}>
              <SubmitButton variant="secondary">验证连接</SubmitButton>
            </form>
            <form action={startSync.bind(null, source.id, true)}>
              <SubmitButton disabled={!caps.supported || !caps.listFiles || busy || !source.enabled}>
                {busy ? "同步中…" : "同步并自动匹配"}
              </SubmitButton>
            </form>
          </>
        }
      />

      <div className="grid gap-3 md:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm font-normal text-muted-foreground">已索引文件</CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-semibold">
            <Link href={`/admin/files?source=${source.id}`}>{source._count.files}</Link>
            {unavailable > 0 && (
              <Link
                href={`/admin/files?source=${source.id}&filter=missing`}
                className="ml-2 text-xs font-normal text-destructive"
              >
                {unavailable} 个不可用
              </Link>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm font-normal text-muted-foreground">未关联</CardTitle>
          </CardHeader>
          <CardContent className="flex items-center justify-between text-2xl font-semibold">
            <Link href={`/admin/files?source=${source.id}&filter=unmapped`}>{unmapped}</Link>
            {unmapped > 0 && (
              <form action={autoMatch.bind(null, source.id)}>
                <SubmitButton size="sm" variant="outline">
                  自动匹配
                </SubmitButton>
              </form>
            )}
          </CardContent>
          {review > 0 && (
            <CardContent className="pt-0 text-xs">
              <Link href="/admin/matching" className="underline">
                {review} 个待人工审核
              </Link>
            </CardContent>
          )}
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm font-normal text-muted-foreground">最近验证</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">{ago(source.lastValidatedAt)}</CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm font-normal text-muted-foreground">最近同步</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">{ago(source.lastSyncedAt)}</CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>能力</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-4 text-sm text-muted-foreground">
          <span>可用：{caps.supported ? "是" : "否"}</span>
          <span>列出文件：{caps.listFiles ? "是" : "否"}</span>
          <span>播放：{caps.playback ? "是" : "否"}</span>
          <span>临时地址：{caps.expiringUrls ? "是" : "否"}</span>
          <span>需要凭证：{caps.requiresCredentials ? "是" : "否"}</span>
          <span>
            授权方式：
            {caps.authorization === "oauth"
              ? "官方 OAuth"
              : caps.authorization === "qrcode"
                ? "扫码登录"
                : caps.authorization === "credentials"
                  ? "服务端凭证"
                  : "无"}
          </span>
          {caps.note && <p className="basis-full">{caps.note}</p>}
        </CardContent>
      </Card>

      {caps.authorization === "qrcode" && (
        <Card>
          <CardHeader>
            <CardTitle>扫码登录</CardTitle>
          </CardHeader>
          <CardContent>
            <QuarkLogin sourceId={source.id} loggedIn={!!source.secrets} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>设置</CardTitle>
        </CardHeader>
        <CardContent>
          <ActionForm action={updateSource.bind(null, source.id)} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="name">名称</Label>
                <Input id="name" name="name" defaultValue={source.name} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rootPath">根目录 / 前缀</Label>
                <Input id="rootPath" name="rootPath" defaultValue={source.rootPath} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="syncIntervalMin">定时同步间隔（分钟）</Label>
                <Input
                  id="syncIntervalMin"
                  name="syncIntervalMin"
                  type="number"
                  min={5}
                  placeholder="留空表示仅手动同步"
                  defaultValue={source.syncIntervalMin ?? ""}
                />
                <p className="text-xs text-muted-foreground">
                  由外部调度器调用 POST /api/cron/sync（需设置 CRON_SECRET）触发；最小 5 分钟。
                </p>
              </div>
            </div>
            <ProviderFields
              fields={def.fields}
              values={source.config as Record<string, unknown>}
              hasSecrets={!!source.secrets}
            />
            <div className="flex items-center gap-2">
              <input
                id="enabled"
                name="enabled"
                type="checkbox"
                defaultChecked={source.enabled}
                className="size-4 accent-primary"
              />
              <Label htmlFor="enabled">启用（停用后其文件不可播放）</Label>
            </div>
            <SubmitButton>保存</SubmitButton>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>同步记录</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {source.syncJobs.length === 0 && <p className="text-muted-foreground">暂无。</p>}
          {source.syncJobs.map((j) => (
            <div key={j.id} data-job-id={j.id} data-job-status={j.status} className="flex flex-wrap items-center gap-3">
              <StatusBadge status={j.status} />
              <span>
                发现 {j.filesSeen} · 新增 {j.filesAdded} · 缺失 {j.filesMissing} · 匹配 {j.filesMatched}
              </span>
              <span className="text-xs text-muted-foreground">
                {ago(j.createdAt)} · {j.trigger === "schedule" ? "定时" : "手动"}
                {j.attempts > 1 ? ` · 第 ${j.attempts} 次尝试` : ""}
              </span>
              {j.status === "FAILED" && !busy && (
                <form action={resumeSync.bind(null, j.id)}>
                  <SubmitButton size="sm" variant="outline">
                    {j.cursor ? "从断点继续" : "重试"}
                  </SubmitButton>
                </form>
              )}
              {j.error && <span className="basis-full text-xs text-destructive">{j.error}</span>}
              {Array.isArray(j.log) && j.log.length > 0 && (
                <details className="basis-full text-xs text-muted-foreground">
                  <summary className="cursor-pointer">同步日志（{j.log.length}）</summary>
                  <ol className="mt-1 space-y-0.5 font-mono">
                    {(j.log as { at: string; level: string; message: string }[]).map((l, i) => (
                      <li key={i} className={l.level === "error" ? "text-destructive" : undefined}>
                        {l.at.slice(11, 19)} {l.message}
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card className="border-destructive/30">
        <CardHeader>
          <CardTitle>危险操作</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <form action={disconnectSource.bind(null, source.id)}>
            <SubmitButton variant="outline" confirm="清除已保存的凭证并停用该来源？">
              断开并清除凭证
            </SubmitButton>
          </form>
          <form action={deleteSource.bind(null, source.id)}>
            <SubmitButton variant="destructive" confirm="删除来源会同时删除其文件索引，确定？">
              删除来源
            </SubmitButton>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
