import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { ConnectionManager } from "@/components/cloud/connection-manager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";
import { listAuthProviders } from "@/server/cloud/auth-provider";
import { listConnections, privateDiagnostics } from "@/server/cloud/connections";
import { requireAdmin } from "@/server/session";

export const metadata = { title: "云盘账户" };

export default async function AdminCloudPage() {
  const admin = await requireAdmin();
  const [connections, diagnostics] = await Promise.all([
    listConnections(db, admin, "GLOBAL"),
    privateDiagnostics(db, admin),
  ]);

  return (
    <div className="space-y-10">
      <div>
        <PageHeader
          title="全局云盘账户"
          description="管理员连接的媒体账户，可向全站用户提供影视库。是否允许共享播放需要逐个账户确认；管理员账户的会员权益不会自动提供给其他用户。"
        />
        <ConnectionManager scope="GLOBAL" connections={connections} providers={listAuthProviders()} admin />
      </div>

      <section className="space-y-3" aria-label="用户个人账户诊断">
        <div>
          <h2 className="text-lg font-semibold">用户个人账户（仅诊断信息）</h2>
          <p className="text-sm text-muted-foreground">
            只显示状态与同步结果。看不到账户名称、文件名、播放地址或凭证。
          </p>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>编号</TableHead>
              <TableHead>提供方</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>健康</TableHead>
              <TableHead>文件数</TableHead>
              <TableHead>最近任务</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {diagnostics.map((d) => (
              <TableRow key={d.id}>
                <TableCell className="font-mono text-xs">{d.id.slice(-8)}</TableCell>
                <TableCell>{d.provider}</TableCell>
                <TableCell>
                  <StatusBadge status={d.status} />
                </TableCell>
                <TableCell className="text-xs">
                  <StatusBadge status={d.health} />
                  {d.healthCheckedAt && (
                    <span className="ml-2 text-muted-foreground">
                      {new Date(d.healthCheckedAt).toLocaleString("zh-CN")}
                    </span>
                  )}
                </TableCell>
                <TableCell>{d.fileCount}</TableCell>
                <TableCell className="text-xs">
                  {d.lastJob ? (
                    <>
                      <StatusBadge status={d.lastJob.status} />
                      {d.lastJob.error && <span className="ml-2 text-destructive">{d.lastJob.error}</span>}
                    </>
                  ) : (
                    "—"
                  )}
                </TableCell>
              </TableRow>
            ))}
            {diagnostics.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  暂无用户连接云盘
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}
