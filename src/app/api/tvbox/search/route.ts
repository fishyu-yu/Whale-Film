import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { RateLimiter } from "@/server/rate-limit";
import { getUser } from "@/server/session";
import { getTvboxSettings, viewerOf } from "@/server/tvbox/service";
import { searchAcrossSites } from "@/server/tvbox/service-core";

// Aggregated TVBox search as newline-delimited JSON, so the page can show results as each site answers:
//   {"type":"site","site":{id,name,ok,error?,ms},"items":[...merged so far]}   (one per site)
//   {"type":"done","total":N,"sites":M,"failed":K}
// The client cancels by aborting the request; that aborts every outstanding site request.
const limiter = new RateLimiter(20, 60_000);
const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const user = await getUser();
  if (!user || user.banned) return NextResponse.json({ error: "login_required" }, { status: 401, headers: noStore });
  if (!limiter.take(user.id))
    return NextResponse.json(
      { error: "rate_limited", message: "搜索太频繁，请稍后再试。" },
      { status: 429, headers: noStore },
    );

  const params = new URL(request.url).searchParams;
  const q = (params.get("q") ?? "").trim();
  if (!q || q.length > 100) return NextResponse.json({ error: "invalid_query" }, { status: 400, headers: noStore });
  const siteIds = params.getAll("site").slice(0, 50);
  const settings = await getTvboxSettings();

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (v: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(v)}\n`));
      try {
        const res = await searchAcrossSites(db, viewerOf(user), q, settings, {
          siteIds: siteIds.length ? siteIds : undefined,
          signal: request.signal,
          onSite: (o, merged) =>
            send({
              type: "site",
              site: { id: o.siteKey, name: o.siteName, ok: o.ok, error: o.error, ms: o.ms },
              items: merged.map((i) => ({
                siteId: i.siteKey,
                siteName: i.siteName,
                vodId: i.vodId,
                name: i.name,
                year: i.year,
                typeName: i.typeName,
                remarks: i.remarks,
              })),
            }),
        });
        send({
          type: "done",
          total: res.items.length,
          sites: res.sites.length,
          failed: res.sites.filter((s) => !s.ok).length,
          cancelled: res.cancelled,
        });
      } catch {
        send({ type: "error", message: "搜索失败，请稍后重试。" });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { ...noStore, "Content-Type": "application/x-ndjson; charset=utf-8" } });
}
