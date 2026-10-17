"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SearchIcon } from "lucide-react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/admin/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { OwnMediaView, TitleCandidate } from "@/server/cloud/media-review";
import { apiJson } from "./api";

// Match review for the signed-in user's own files. Candidates are published
// titles only; confirming links the file to the work and nothing else.

function Candidate({ c, onPick, busy }: { c: TitleCandidate; onPick: () => void; busy: boolean }) {
  return (
    <li className="flex items-center gap-3 rounded-md border border-white/10 p-2">
      {c.posterUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={c.posterUrl} alt="" className="h-14 w-10 rounded object-cover" loading="lazy" />
      ) : (
        <div className="h-14 w-10 rounded bg-white/5" aria-hidden />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{c.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          {c.originalName && c.originalName !== c.name ? `${c.originalName} · ` : ""}
          {c.year ?? "—"} · {c.type === "MOVIE" ? "电影" : "剧集"} · 匹配度 {Math.round(c.score * 100)}%
        </p>
      </div>
      <Button size="sm" disabled={busy} onClick={onPick}>
        确认
      </Button>
    </li>
  );
}

function Row({ item }: { item: OwnMediaView }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<TitleCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);

  const candidates = found ?? item.candidates;

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const confirm = (titleId: string) =>
    run(
      () => apiJson("/api/v1/cloud/media/confirm", { method: "POST", json: { fileIds: [item.id], titleId } }),
      "已关联到作品",
    );

  async function search() {
    setBusy(true);
    try {
      const r = await apiJson<{ candidates: TitleCandidate[] }>("/api/v1/cloud/media/match", {
        method: "POST",
        json: { fileId: item.id, query: query.trim() || undefined },
      });
      setFound(r.candidates);
      if (r.candidates.length === 0) toast.info("没有找到候选作品");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const p = item.parsed;
  return (
    <li className="space-y-3 rounded-xl border border-white/10 p-4" data-file={item.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-xs" title={item.path}>
            {item.path}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            识别为：{p.kind === "unknown" ? "无法识别" : p.title}
            {p.year ? `（${p.year}）` : ""}
            {p.season != null && p.episode != null ? ` · 第 ${p.season} 季第 ${p.episode} 集` : ""}
            {item.resolutionHeight ? ` · ${item.resolutionHeight >= 2160 ? "4K" : `${item.resolutionHeight}p`}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!item.available && <Badge variant="outline">文件不可用</Badge>}
          <StatusBadge status={item.matchStatus} />
        </div>
      </div>

      {item.matched ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>
            已关联：<strong>{item.matched.name}</strong>
            {item.matched.episode ? ` · S${item.matched.episode.season}E${item.matched.episode.number}` : ""}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(
                () =>
                  apiJson("/api/v1/cloud/media/unmatch", {
                    method: "POST",
                    json: { fileId: item.id, action: "unmatch" },
                  }),
                "已取消关联",
              )
            }
          >
            重新匹配
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {candidates.length > 0 && (
            <ul className="space-y-2" aria-label="候选作品">
              {candidates.map((c) => (
                <Candidate key={c.titleId} c={c} busy={busy} onPick={() => void confirm(c.titleId)} />
              ))}
            </ul>
          )}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="换个名字重新搜索"
              aria-label="搜索作品"
              maxLength={100}
            />
            <Button type="submit" variant="outline" disabled={busy}>
              <SearchIcon /> 搜索
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    apiJson("/api/v1/cloud/media/unmatch", {
                      method: "POST",
                      json: { fileId: item.id, action: "ignore" },
                    }),
                  "已忽略",
                )
              }
            >
              忽略
            </Button>
          </form>
        </div>
      )}
    </li>
  );
}

export function MediaReview({ items }: { items: OwnMediaView[] }) {
  if (items.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-white/15 p-10 text-center text-sm text-muted-foreground">
        没有需要处理的文件。连接云盘并同步目录后，识别出的影视会显示在这里。
      </p>
    );
  }
  return (
    <ul className="space-y-3">
      {items.map((i) => (
        <Row key={i.id} item={i} />
      ))}
    </ul>
  );
}
