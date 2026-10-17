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
import type { MetadataMatchOption } from "@/server/cloud/private-titles";
import { apiJson } from "./api";

// Match review for the signed-in user's own files. Candidates are published
// titles and the user's own private titles; for a work the site does not have,
// the user can search the metadata provider and create a private title that
// only they can see.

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

function MetadataOption({ o, onPick, busy }: { o: MetadataMatchOption; onPick: () => void; busy: boolean }) {
  return (
    <li className="flex items-center gap-3 rounded-md border border-white/10 p-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{o.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          {o.originalName && o.originalName !== o.name ? `${o.originalName} · ` : ""}
          {o.year ?? "—"} · {o.ref.kind === "movie" ? "电影" : "剧集"}
          {o.published ? " · 站内已有该作品" : o.ownTitleId ? " · 你已创建过私人作品" : " · 站内没有，将创建私人作品"}
        </p>
        {o.overview && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{o.overview}</p>}
      </div>
      <Button size="sm" disabled={busy} onClick={onPick}>
        {o.published ? "关联站内作品" : "创建私人作品并关联"}
      </Button>
    </li>
  );
}

/** "Not on the site?": search the metadata provider and attach the file to a private title. */
function PrivateMatch({ item, busy, run }: { item: OwnMediaView; busy: boolean; run: RunFn }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<MetadataMatchOption[] | null>(null);
  const [searching, setSearching] = useState(false);

  async function search() {
    setSearching(true);
    try {
      const r = await apiJson<{ query: string; options: MetadataMatchOption[] }>(
        "/api/v1/cloud/media/metadata-search",
        {
          method: "POST",
          json: { fileId: item.id, query: query.trim() || undefined },
        },
      );
      setOptions(r.options);
      // Show what was searched when the field was empty, without overwriting text typed meanwhile.
      setQuery((q) => (q.trim() ? q : r.query));
      if (r.options.length === 0) toast.info("没有找到匹配的作品");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSearching(false);
    }
  }

  if (!open) {
    return (
      <Button
        type="button"
        variant="link"
        className="h-auto p-0 text-xs"
        onClick={() => {
          setOpen(true);
          void search();
        }}
      >
        站内没有这部作品？
      </Button>
    );
  }
  return (
    <div className="space-y-2 rounded-md border border-dashed border-white/15 p-3" aria-label="创建私人作品">
      <p className="text-xs text-muted-foreground">
        从元数据库查找作品。站内没有时会创建一部只有你自己能看到的私人作品，不会出现在站内片库或管理后台，也不使用第三方海报。
      </p>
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
          placeholder="作品名称"
          aria-label="元数据搜索"
          maxLength={100}
        />
        <Button type="submit" variant="outline" disabled={busy || searching}>
          <SearchIcon /> 查找
        </Button>
      </form>
      {options && options.length > 0 && (
        <ul className="space-y-2" aria-label="元数据结果">
          {options.map((o) => (
            <MetadataOption
              key={`${o.provider}:${o.ref.kind}:${o.ref.id}`}
              o={o}
              busy={busy}
              onPick={() =>
                void run(
                  () =>
                    apiJson("/api/v1/cloud/media/private-match", {
                      method: "POST",
                      json: { fileIds: [item.id], provider: o.provider, ref: `${o.ref.kind}:${o.ref.id}` },
                    }),
                  o.published ? "已关联到站内作品" : "已创建私人作品并关联",
                )
              }
            />
          ))}
        </ul>
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={busy || item.parsed.kind === "unknown"}
        onClick={() =>
          void run(
            () =>
              apiJson("/api/v1/cloud/media/private-match", {
                method: "POST",
                json: { fileIds: [item.id], fromFileName: true },
              }),
            "已按文件名创建私人作品",
          )
        }
      >
        直接按文件名创建
      </Button>
    </div>
  );
}

type RunFn = (fn: () => Promise<unknown>, ok: string) => Promise<void>;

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
          <PrivateMatch item={item} busy={busy} run={run} />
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
