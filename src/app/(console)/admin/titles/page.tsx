import Link from "next/link";
import Form from "next/form";
import type { Prisma } from "@/generated/prisma/client";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { db } from "@/lib/db";
import { GLOBAL_ONLY } from "@/server/cloud/access";

export const metadata = { title: "影视作品" };

export default async function AdminTitles({ searchParams }: PageProps<"/admin/titles">) {
  const sp = await searchParams;
  const status =
    typeof sp.status === "string" && ["DRAFT", "PUBLISHED", "ARCHIVED"].includes(sp.status) ? sp.status : undefined;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const where: Prisma.TitleWhereInput = {
    // Private titles belong to their owners and are not part of the administrator's catalog.
    ownerUserId: null,
    ...(status ? { status: status as "DRAFT" | "PUBLISHED" | "ARCHIVED" } : {}),
    ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
  };
  const titles = await db.title.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    take: 500,
    include: { _count: { select: { files: { where: { source: GLOBAL_ONLY } }, seasons: true } } },
  });

  return (
    <div>
      <PageHeader
        title="影视作品"
        description="同步自动生成的作品为草稿，审核后发布才会在前台显示。"
        actions={
          <>
            <Button asChild variant="outline">
              <Link href="/admin/metadata">搜索 TMDB</Link>
            </Button>
            <Button asChild>
              <Link href="/admin/titles/new">新建作品</Link>
            </Button>
          </>
        }
      />
      <Form action="/admin/titles" className="mb-4 flex flex-wrap gap-2">
        <Input name="q" defaultValue={q} placeholder="搜索名称" className="w-56" />
        <select
          name="status"
          defaultValue={status ?? ""}
          className="h-9 rounded-md border border-input bg-transparent px-3 text-sm [&>option]:bg-popover"
        >
          <option value="">全部状态</option>
          <option value="DRAFT">草稿</option>
          <option value="PUBLISHED">已发布</option>
          <option value="ARCHIVED">已下架</option>
        </select>
        <Button type="submit" variant="secondary">
          筛选
        </Button>
      </Form>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>名称</TableHead>
            <TableHead>类型</TableHead>
            <TableHead>年份</TableHead>
            <TableHead>文件</TableHead>
            <TableHead>元数据</TableHead>
            <TableHead>状态</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {titles.map((t) => (
            <TableRow key={t.id}>
              <TableCell>
                <Link href={`/admin/titles/${t.id}`} className="font-medium hover:underline">
                  {t.name}
                </Link>
              </TableCell>
              <TableCell>
                {t.type === "SERIES" ? `剧集（${t._count.seasons} 季）` : "电影"}
                {t.isAnime ? " · 动漫" : ""}
              </TableCell>
              <TableCell>{t.year ?? "—"}</TableCell>
              <TableCell>{t._count.files}</TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {t.metadataProvider ? (
                  <span title={t.metadataSyncError ?? undefined}>
                    {t.metadataProvider}
                    {t.tmdbId ? ` #${t.tmdbId}` : ""}
                    {t.metadataSyncError ? " · 同步失败" : t.metadataSyncedAt ? "" : " · 未同步"}
                  </span>
                ) : (
                  t.metadataSource
                )}
              </TableCell>
              <TableCell>
                <StatusBadge status={t.status} />
              </TableCell>
            </TableRow>
          ))}
          {titles.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                没有作品
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
