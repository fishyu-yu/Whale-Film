import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { db } from "@/lib/db";
import { requireAdmin } from "@/server/session";
import { clientFor, searchAcrossSites, type SiteRow } from "@/server/tvbox/service-core";
import { getTvboxSettings, viewerOf } from "@/server/tvbox/service";
import type { ListResult } from "@/server/tvbox/types";

export const metadata = { title: "检索站点内容" };

export default async function BrowsePage({ searchParams }: PageProps<"/admin/tvbox/browse">) {
  const admin = await requireAdmin();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const siteId = typeof sp.site === "string" ? sp.site : "";
  const tid = typeof sp.tid === "string" ? sp.tid : "";
  const page = Math.max(1, Number(typeof sp.pg === "string" ? sp.pg : 1) || 1);
  const settings = await getTvboxSettings();
  const viewer = viewerOf(admin);

  const sites = await db.tvboxSite.findMany({
    where: {
      enabled: true,
      support: settings.spiderHostUrl ? { in: ["supported", "spider"] } : "supported",
      config: { scope: "GLOBAL", enabled: true },
    },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const site = siteId
    ? await db.tvboxSite.findFirst({ where: { id: siteId, config: { scope: "GLOBAL" } }, include: { config: true } })
    : null;

  let results: {
    siteId: string;
    siteName: string;
    vodId: string;
    name: string;
    year: string;
    remarks: string;
    typeName: string;
  }[] = [];
  let failures: { name: string; error: string }[] = [];
  let categories: { id: string; name: string }[] = [];
  let paging: ListResult["page"] | null = null;
  let error: string | null = null;

  if (q) {
    const res = await searchAcrossSites(db, viewer, q, settings, { siteIds: site ? [site.id] : undefined });
    results = res.items.map((i) => ({
      siteId: i.siteKey,
      siteName: i.siteName,
      vodId: i.vodId,
      name: i.name,
      year: i.year,
      remarks: i.remarks,
      typeName: i.typeName,
    }));
    failures = res.sites.filter((s) => !s.ok).map((s) => ({ name: s.siteName, error: s.error ?? "" }));
  } else if (site) {
    try {
      const client = clientFor(site as SiteRow, settings);
      const home = await client.home();
      categories = home.categories;
      const list = tid ? await client.category(tid, page) : home.list;
      paging = list.page;
      results = list.items.map((i) => ({
        siteId: site.id,
        siteName: site.name,
        vodId: i.vodId,
        name: i.name,
        year: i.year,
        remarks: i.remarks,
        typeName: i.typeName,
      }));
    } catch (e) {
      error = (e as Error).message;
    }
  }

  const href = (extra: Record<string, string>) => {
    const p = new URLSearchParams({ ...(siteId ? { site: siteId } : {}), ...(q ? { q } : {}), ...extra });
    return `/admin/tvbox/browse?${p}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader title="检索站点内容" description="在已启用的全局站点中搜索或按分类浏览，再匹配 TMDB 并加入影视库。" />
      <form className="flex flex-wrap gap-2" method="get">
        <Input name="q" defaultValue={q} placeholder="片名关键词（可中文 / 英文）" className="max-w-sm" />
        <select name="site" defaultValue={siteId} className="h-9 rounded-md border bg-transparent px-3 text-sm">
          <option value="">所有站点（聚合搜索）</option>
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <Button type="submit">搜索</Button>
      </form>

      {categories.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {categories.map((c) => (
            <Link key={c.id} href={href({ tid: c.id })}>
              <Badge variant={tid === c.id ? "default" : "outline"}>{c.name}</Badge>
            </Link>
          ))}
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertTitle>站点请求失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {failures.length > 0 && (
        <Alert>
          <AlertTitle>{failures.length} 个站点未返回结果（其余站点不受影响）</AlertTitle>
          <AlertDescription>{failures.map((f) => `${f.name}：${f.error}`).join("；")}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {results.map((r) => (
          <Card key={`${r.siteId}:${r.vodId}`} className="transition-colors hover:bg-white/5">
            <CardContent className="pt-4">
              <Link
                href={`/admin/tvbox/resource?site=${r.siteId}&vod=${encodeURIComponent(r.vodId)}`}
                className="font-medium hover:underline"
              >
                {r.name}
              </Link>
              <div className="mt-1 text-xs text-muted-foreground">
                {[r.year, r.typeName, r.remarks].filter(Boolean).join(" · ")} — {r.siteName}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      {(q || site) && results.length === 0 && !error && <p className="text-sm text-muted-foreground">没有结果。</p>}
      {paging && tid && (
        <div className="flex gap-3 text-sm">
          {page > 1 && (
            <Link href={href({ tid, pg: String(page - 1) })} className="underline">
              上一页
            </Link>
          )}
          <span>
            第 {paging.page} / {paging.pageCount} 页
          </span>
          {page < paging.pageCount && (
            <Link href={href({ tid, pg: String(page + 1) })} className="underline">
              下一页
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
