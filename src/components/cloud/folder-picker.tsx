"use client";

import { useEffect, useState } from "react";
import { ChevronRightIcon, FolderIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiJson } from "./api";

// Folder picker shared by administrators and users. It only ever talks to
// /api/v1/cloud/connections/<id>/..., where ownership is checked on the server.

type Folder = { id: string; name: string; path: string; hasChildren: boolean; selected: boolean };
type Result = { key: string; folders: Folder[]; error: string | null };

type Props = {
  connectionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a folder was added, so the caller can refresh its list. */
  onChanged: () => void;
};

export function FolderPicker({ connectionId, open, onOpenChange, onChanged }: Props) {
  const [path, setPath] = useState("");
  const [query, setQuery] = useState("");
  const [recursive, setRecursive] = useState(true);
  const [excludes, setExcludes] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);

  const key = `${path}\u0000${query}`;
  const loading = open && result?.key !== key;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const t = setTimeout(
      () => {
        const params = new URLSearchParams({ parent: path });
        if (query.trim()) params.set("q", query.trim());
        apiJson<{ folders: Folder[] }>(`/api/v1/cloud/connections/${connectionId}/folders?${params}`)
          .then((r) => !cancelled && setResult({ key, folders: r.folders, error: null }))
          .catch((e: Error) => !cancelled && setResult({ key, folders: [], error: e.message }));
      },
      query ? 250 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [open, connectionId, path, query, key]);

  const crumbs = path ? path.split("/") : [];

  async function select(folderPath: string, label: string) {
    setBusy(true);
    try {
      await apiJson(`/api/v1/cloud/connections/${connectionId}/sync-roots`, {
        method: "POST",
        json: {
          folderPath,
          recursive,
          excludes: excludes
            .split(/[,，\n]/)
            .map((s) => s.trim())
            .filter(Boolean),
        },
      });
      toast.success(`已添加同步目录：${label}`);
      setResult(null);
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>选择同步目录</DialogTitle>
          <DialogDescription>只会索引你选择的目录。可以选择多个目录，也可以选择根目录。</DialogDescription>
        </DialogHeader>

        <nav aria-label="当前位置" className="flex flex-wrap items-center gap-1 text-sm">
          <button type="button" className="hover:underline" onClick={() => setPath("")}>
            根目录
          </button>
          {crumbs.map((c, i) => (
            <span key={`${c}-${i}`} className="flex items-center gap-1">
              <ChevronRightIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <button
                type="button"
                className="hover:underline"
                onClick={() => setPath(crumbs.slice(0, i + 1).join("/"))}
              >
                {c}
              </button>
            </span>
          ))}
        </nav>

        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索当前目录下的文件夹"
          aria-label="搜索目录"
        />

        <div className="max-h-64 overflow-y-auto rounded-lg border border-white/10" aria-busy={loading}>
          {loading && (
            <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground" role="status">
              <Loader2Icon className="size-4 animate-spin" aria-hidden /> 正在读取目录…
            </p>
          )}
          {!loading && result?.error && (
            <p className="p-4 text-sm text-destructive" role="alert">
              {result.error}
            </p>
          )}
          {!loading && !result?.error && result?.folders.length === 0 && (
            <p className="p-4 text-sm text-muted-foreground">没有子目录</p>
          )}
          <ul>
            {!loading &&
              result?.folders.map((f) => (
                <li key={f.id} className="flex items-center gap-2 border-b border-white/5 px-3 py-2 last:border-0">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 text-left hover:underline"
                    onClick={() => {
                      setQuery("");
                      setPath(f.path);
                    }}
                  >
                    <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate">{f.name}</span>
                  </button>
                  {f.selected ? (
                    <span className="text-xs text-muted-foreground">已选择</span>
                  ) : (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void select(f.path, f.name)}>
                      选择
                    </Button>
                  )}
                </li>
              ))}
          </ul>
        </div>

        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <Checkbox id="recursive" checked={recursive} onCheckedChange={(v) => setRecursive(v === true)} />
            <Label htmlFor="recursive">包含子目录（递归扫描）</Label>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="excludes">排除目录（逗号分隔，目录名或路径）</Label>
            <Input
              id="excludes"
              value={excludes}
              onChange={(e) => setExcludes(e.target.value)}
              placeholder="例如：Trash, 备份"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void select(path, path ? (crumbs.at(-1) ?? path) : "根目录")}
          >
            {path ? "选择当前目录" : "选择根目录"}
          </Button>
          <Button onClick={() => onOpenChange(false)}>完成</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
