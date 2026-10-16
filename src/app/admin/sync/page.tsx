import Link from "next/link";
import { format } from "date-fns";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";

export const metadata = { title: "同步任务" };

export default async function SyncJobsPage() {
  const jobs = await db.syncJob.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { source: { select: { id: true, name: true } }, triggeredBy: { select: { name: true } } },
  });
  return (
    <div>
      <PageHeader title="同步任务" description="在媒体来源详情页中触发同步。任务在应用进程内轻量执行。" />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>时间</TableHead>
            <TableHead>来源</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>发现 / 新增 / 缺失 / 匹配</TableHead>
            <TableHead>耗时</TableHead>
            <TableHead>触发者</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {jobs.map((j) => (
            <TableRow key={j.id}>
              <TableCell className="whitespace-nowrap">{format(j.createdAt, "yyyy-MM-dd HH:mm:ss")}</TableCell>
              <TableCell>
                <Link href={`/admin/sources/${j.source.id}`} className="hover:underline">
                  {j.source.name}
                </Link>
              </TableCell>
              <TableCell>
                <StatusBadge status={j.status} />
                {j.error && (
                  <p className="mt-1 max-w-xs truncate text-xs text-destructive" title={j.error}>
                    {j.error}
                  </p>
                )}
              </TableCell>
              <TableCell className="tabular-nums">
                {j.filesSeen} / {j.filesAdded} / {j.filesMissing} / {j.filesMatched}
              </TableCell>
              <TableCell>
                {j.startedAt && j.finishedAt
                  ? `${((j.finishedAt.getTime() - j.startedAt.getTime()) / 1000).toFixed(1)} 秒`
                  : "—"}
              </TableCell>
              <TableCell>{j.triggeredBy?.name ?? "系统"}</TableCell>
            </TableRow>
          ))}
          {jobs.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                暂无同步任务
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
