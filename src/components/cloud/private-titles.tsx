"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { OwnPrivateTitle } from "@/server/cloud/private-titles";
import { apiJson } from "./api";

// The signed-in user's private titles: works only they can see, created from their own files.
export function PrivateTitles({ titles }: { titles: OwnPrivateTitle[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  async function remove(t: OwnPrivateTitle) {
    if (!window.confirm(`删除私人作品《${t.name}》？文件会回到待审核，收藏与观看进度会一并删除。`)) return;
    setBusy(t.id);
    try {
      await apiJson(`/api/v1/cloud/private-titles/${t.id}`, { method: "DELETE" });
      toast.success("已删除");
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (titles.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-white/15 p-6 text-center text-sm text-muted-foreground">
        还没有私人作品。站内没有的影片可以在上方“站内没有这部作品？”中创建。
      </p>
    );
  }
  return (
    <ul className="space-y-2" aria-label="私人作品">
      {titles.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center gap-3 rounded-md border border-white/10 px-3 py-2">
          <span className="min-w-0 flex-1 truncate">
            {t.fileCount > 0 ? (
              <Link href={`/title/${t.slug}`} className="font-medium hover:underline">
                {t.name}
              </Link>
            ) : (
              <span className="font-medium">{t.name}</span>
            )}
            <span className="ml-2 text-xs text-muted-foreground">
              {t.year ?? "—"} · {t.type === "MOVIE" ? "电影" : "剧集"} · {t.fileCount} 个文件
            </span>
          </span>
          <Badge variant="secondary">仅自己可见</Badge>
          {t.fileCount === 0 && <Badge variant="outline">无文件，不显示在片库</Badge>}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`删除 ${t.name}`}
            disabled={busy === t.id}
            onClick={() => void remove(t)}
          >
            <Trash2Icon />
          </Button>
        </li>
      ))}
    </ul>
  );
}
