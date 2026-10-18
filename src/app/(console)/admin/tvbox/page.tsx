import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import { ActionForm } from "@/components/admin/action-form";
import { PageHeader } from "@/components/admin/page-header";
import { SubmitButton } from "@/components/admin/submit-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";
import { getTvboxSettings } from "@/server/tvbox/service";
import { saveSettingsAction } from "./actions";

export const metadata = { title: "影视源管理" };

const ago = (d: Date | null) => (d ? formatDistanceToNow(d, { addSuffix: true, locale: zhCN }) : "从未");

export default async function TvboxPage() {
  const [configs, settings] = await Promise.all([
    db.tvboxConfig.findMany({
      where: { scope: "GLOBAL" },
      orderBy: { createdAt: "asc" },
      include: { sites: { select: { enabled: true, support: true } } },
    }),
    getTvboxSettings(),
  ]);
  return (
    <div className="space-y-6">
      <PageHeader
        title="影视源管理（TVBox）"
        description="导入 TVBox / 影视仓配置，管理站点，把站点内容匹配到 TMDB 并加入影视库。全局配置对所有用户可用。"
        actions={
          <>
            <Button asChild variant="secondary">
              <Link href="/admin/tvbox/browse">检索站点内容</Link>
            </Button>
            <Button asChild>
              <Link href="/admin/tvbox/new">添加配置</Link>
            </Button>
          </>
        }
      />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>名称</TableHead>
            <TableHead>站点（可用 / 全部）</TableHead>
            <TableHead>版本</TableHead>
            <TableHead>最近同步</TableHead>
            <TableHead>状态</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {configs.map((c) => (
            <TableRow key={c.id}>
              <TableCell>
                <Link href={`/admin/tvbox/${c.id}`} className="font-medium hover:underline">
                  {c.name}
                </Link>
                <div className="font-mono text-xs break-all text-muted-foreground">{c.sourceUrl ?? "粘贴 / 上传"}</div>
              </TableCell>
              <TableCell>
                {c.sites.filter((s) => s.enabled).length} / {c.sites.length}
              </TableCell>
              <TableCell>v{c.currentVersion}</TableCell>
              <TableCell>{ago(c.lastSyncedAt)}</TableCell>
              <TableCell className="space-x-1">
                <Badge variant={c.enabled ? "default" : "outline"}>{c.enabled ? "已启用" : "已停用"}</Badge>
                {c.lastError && <Badge variant="destructive">同步失败</Badge>}
              </TableCell>
            </TableRow>
          ))}
          {configs.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                还没有 TVBox 配置。点击“添加配置”，粘贴或导入一份影视仓 JSON/XML 配置。
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>

      <Card>
        <CardHeader>
          <CardTitle>系统设置</CardTitle>
          <CardDescription>并发、超时和缓存同时限制聚合搜索对第三方站点的压力。</CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveSettingsAction} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="请求超时（秒）" name="requestTimeoutSec" value={settings.requestTimeoutMs / 1000} />
              <Field label="聚合搜索单站超时（秒）" name="searchTimeoutSec" value={settings.searchTimeoutMs / 1000} />
              <Field label="最大并发站点数" name="maxConcurrency" value={settings.maxConcurrency} />
              <Field label="结果缓存（秒，0 = 关闭）" name="cacheTtlSec" value={settings.cacheTtlSec} />
              <Field
                label="自动刷新间隔（分钟，留空 = 手动）"
                name="autoRefreshMin"
                value={settings.autoRefreshMin ?? ""}
              />
              <div className="space-y-1.5">
                <Label htmlFor="spiderHostUrl">Spider 宿主地址（可选）</Label>
                <Input
                  id="spiderHostUrl"
                  name="spiderHostUrl"
                  defaultValue={settings.spiderHostUrl}
                  placeholder="未配置：Spider/JAR 站点保持不可用"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="allowPrivateConfigs" defaultChecked={settings.allowPrivateConfigs} />
              允许普通用户添加仅自己可见的私人配置
            </label>
            <SubmitButton>保存设置</SubmitButton>
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}

function Field({ label, name, value }: { label: string; name: string; value: string | number }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input id={name} name={name} type="number" min={0} defaultValue={value} />
    </div>
  );
}
