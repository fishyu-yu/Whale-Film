import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";
import { getProviderDefinition } from "@/server/providers/registry";
import { GLOBAL_ONLY } from "@/server/cloud/access";

export const metadata = { title: "媒体来源" };

export default async function SourcesPage() {
  const sources = await db.mediaSource.findMany({
    where: GLOBAL_ONLY,
    orderBy: { createdAt: "asc" },
    include: { _count: { select: { files: { where: { missing: false } } } } },
  });
  return (
    <div>
      <PageHeader
        title="媒体来源"
        description="由管理员统一配置。凭证加密存储，普通用户不会接触到。"
        actions={
          <Button asChild>
            <Link href="/admin/sources/new">新增来源</Link>
          </Button>
        }
      />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>名称</TableHead>
            <TableHead>提供方</TableHead>
            <TableHead>根目录</TableHead>
            <TableHead>文件</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>健康</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sources.map((s) => (
            <TableRow key={s.id}>
              <TableCell>
                <Link href={`/admin/sources/${s.id}`} className="font-medium hover:underline">
                  {s.name}
                </Link>
                {!s.enabled && <span className="ml-2 text-xs text-muted-foreground">已停用</span>}
              </TableCell>
              <TableCell>{getProviderDefinition(s.provider).displayName}</TableCell>
              <TableCell className="font-mono text-xs">{s.rootPath || "/"}</TableCell>
              <TableCell>{s._count.files}</TableCell>
              <TableCell>
                <StatusBadge status={s.status} />
              </TableCell>
              <TableCell className="text-xs" title={s.healthMessage ?? undefined}>
                <StatusBadge status={s.health} />
                {s.healthCheckedAt && (
                  <span className="ml-2 text-muted-foreground">{s.healthCheckedAt.toLocaleString("zh-CN")}</span>
                )}
              </TableCell>
            </TableRow>
          ))}
          {sources.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                尚未配置媒体来源
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
