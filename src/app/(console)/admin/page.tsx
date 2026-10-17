import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { db } from "@/lib/db";
import { GLOBAL_ONLY } from "@/server/cloud/access";

export default async function AdminDashboard() {
  const [published, drafts, files, unmapped, missing, sources, users, jobs] = await Promise.all([
    db.title.count({ where: { status: "PUBLISHED" } }),
    db.title.count({ where: { status: "DRAFT" } }),
    db.mediaFile.count({ where: { missing: false, source: GLOBAL_ONLY } }),
    db.mediaFile.count({ where: { missing: false, titleId: null, source: GLOBAL_ONLY } }),
    db.mediaFile.count({ where: { missing: true, source: GLOBAL_ONLY } }),
    db.mediaSource.findMany({
      where: GLOBAL_ONLY,
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, provider: true, status: true, enabled: true },
    }),
    db.user.count(),
    db.syncJob.findMany({
      where: { source: GLOBAL_ONLY },
      orderBy: { createdAt: "desc" },
      take: 5,
      include: { source: { select: { name: true } } },
    }),
  ]);

  const stats = [
    { label: "已发布作品", value: published, href: "/admin/titles?status=PUBLISHED" },
    { label: "待审核草稿", value: drafts, href: "/admin/titles?status=DRAFT" },
    { label: "已索引文件", value: files, href: "/admin/files" },
    { label: "未关联文件", value: unmapped, href: "/admin/files?filter=unmapped" },
    { label: "缺失文件", value: missing, href: "/admin/files?filter=missing" },
    { label: "注册用户", value: users, href: "/admin/users" },
  ];

  return (
    <div className="space-y-8">
      <PageHeader title="概览" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {stats.map((s) => (
          <Link key={s.label} href={s.href}>
            <Card className="transition-colors hover:bg-white/5">
              <CardHeader className="pb-1">
                <CardTitle className="text-sm font-normal text-muted-foreground">{s.label}</CardTitle>
              </CardHeader>
              <CardContent className="text-3xl font-semibold tabular-nums">{s.value}</CardContent>
            </Card>
          </Link>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>媒体来源</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {sources.length === 0 && <p className="text-sm text-muted-foreground">尚未配置媒体来源。</p>}
            {sources.map((s) => (
              <Link
                key={s.id}
                href={`/admin/sources/${s.id}`}
                className="flex items-center justify-between rounded-md p-2 hover:bg-white/5"
              >
                <span>
                  {s.name}{" "}
                  <span className="text-xs text-muted-foreground">
                    ({s.provider}
                    {s.enabled ? "" : "，已停用"})
                  </span>
                </span>
                <StatusBadge status={s.status} />
              </Link>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>最近同步</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {jobs.length === 0 && <p className="text-sm text-muted-foreground">暂无同步记录。</p>}
            {jobs.map((j) => (
              <div key={j.id} className="flex items-center justify-between p-2 text-sm">
                <span>
                  {j.source.name} · 新增 {j.filesAdded} / 共 {j.filesSeen}
                  <span className="ml-2 text-xs text-muted-foreground">
                    {formatDistanceToNow(j.createdAt, { addSuffix: true, locale: zhCN })}
                  </span>
                </span>
                <StatusBadge status={j.status} />
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
