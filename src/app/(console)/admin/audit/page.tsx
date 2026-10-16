import { format } from "date-fns";
import { PageHeader } from "@/components/admin/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";

export const metadata = { title: "操作日志" };

export default async function AuditPage() {
  const logs = await db.auditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 300,
    include: { actor: { select: { name: true } } },
  });
  return (
    <div>
      <PageHeader title="操作日志" description="最近 300 条管理操作。" />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>时间</TableHead>
            <TableHead>操作者</TableHead>
            <TableHead>操作</TableHead>
            <TableHead>对象</TableHead>
            <TableHead>详情</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {logs.map((l) => (
            <TableRow key={l.id}>
              <TableCell className="whitespace-nowrap">{format(l.createdAt, "yyyy-MM-dd HH:mm:ss")}</TableCell>
              <TableCell>{l.actor ? l.actor.name : "系统"}</TableCell>
              <TableCell className="font-mono text-xs">{l.action}</TableCell>
              <TableCell className="text-xs">
                {l.entityType}
                {l.entityId ? ` · ${l.entityId}` : ""}
              </TableCell>
              <TableCell className="max-w-sm truncate font-mono text-xs text-muted-foreground">
                {l.details ? JSON.stringify(l.details) : ""}
              </TableCell>
            </TableRow>
          ))}
          {logs.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                暂无记录
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
