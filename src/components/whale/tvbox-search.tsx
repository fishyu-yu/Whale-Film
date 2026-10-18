"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

type Item = {
  siteId: string;
  siteName: string;
  vodId: string;
  name: string;
  year: string;
  typeName: string;
  remarks: string;
};
type SiteState = { id: string; name: string; ok: boolean; error?: string; ms: number };

/** Aggregated TVBox search: results appear as each site answers; "取消" aborts every outstanding site request. */
export function TvboxSearch() {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [sites, setSites] = useState<SiteState[]>([]);
  const [state, setState] = useState<"idle" | "searching" | "done" | "cancelled" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    const keyword = q.trim();
    if (!keyword) return;
    cancel();
    const ctl = new AbortController();
    abort.current = ctl;
    setItems([]);
    setSites([]);
    setMessage(null);
    setState("searching");
    try {
      const res = await fetch(`/api/tvbox/search?q=${encodeURIComponent(keyword)}`, { signal: ctl.signal });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        setMessage(res.status === 401 ? "请先登录。" : (body?.message ?? "搜索失败，请稍后重试。"));
        setState("error");
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line) as
            | { type: "site"; site: SiteState; items: Item[] }
            | { type: "done"; cancelled?: boolean }
            | { type: "error"; message: string };
          if (msg.type === "site") {
            setItems(msg.items);
            setSites((s) => [...s, msg.site]);
          } else if (msg.type === "error") {
            setMessage(msg.message);
            setState("error");
          } else {
            setState(msg.cancelled ? "cancelled" : "done");
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") setState("cancelled");
      else {
        setMessage("网络错误，请稍后重试。");
        setState("error");
      }
    }
  }

  const failed = sites.filter((s) => !s.ok);
  return (
    <div className="tvbox-search">
      <form onSubmit={run} className="tvbox-search-form" role="search">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索影视源中的片名（中文或英文）"
          maxLength={100}
          aria-label="搜索影视源"
        />
        <button type="submit" className="btn btn-play" disabled={state === "searching"}>
          搜索
        </button>
        {state === "searching" && (
          <button type="button" className="btn btn-info" onClick={cancel}>
            取消
          </button>
        )}
      </form>

      <p className="tvbox-status" aria-live="polite">
        {state === "searching" && `搜索中… 已有 ${sites.length} 个站点返回，${items.length} 条结果`}
        {state === "done" &&
          `共 ${items.length} 条结果（${sites.length} 个站点${failed.length ? `，${failed.length} 个未响应` : ""}）`}
        {state === "cancelled" && `已取消，已显示 ${items.length} 条结果`}
        {message}
      </p>
      {failed.length > 0 && state !== "searching" && (
        <p className="tvbox-status tvbox-failed">未响应：{failed.map((s) => `${s.name}（${s.error}）`).join("、")}</p>
      )}

      <ul className="tvbox-results">
        {items.map((i) => (
          <li key={`${i.siteId}:${i.vodId}`}>
            <Link href={`/sources/watch?site=${i.siteId}&vod=${encodeURIComponent(i.vodId)}`} prefetch={false}>
              <strong>{i.name}</strong>
              <span>{[i.year, i.typeName, i.remarks].filter(Boolean).join(" · ")}</span>
              <em>{i.siteName}</em>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
