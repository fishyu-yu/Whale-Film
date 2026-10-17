"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FolderPlusIcon, Loader2Icon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/admin/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { ConnectionView } from "@/server/cloud/connections";
import type { EntitlementView } from "@/server/cloud/entitlements";
import type { SyncRootView } from "@/server/cloud/folders";
import type { SyncJobView } from "@/server/cloud/sync-queue";
import { apiJson } from "./api";
import { FolderPicker } from "./folder-picker";

const INTERVALS = [
  { value: "", label: "仅手动同步" },
  { value: "60", label: "每小时" },
  { value: "360", label: "每 6 小时" },
  { value: "1440", label: "每天" },
];

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("zh-CN") : "从未");

const bytes = (n: number | null) => {
  if (n == null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
};

type Props = { connection: ConnectionView; admin: boolean };

export function ConnectionCard({ connection: c, admin }: Props) {
  const router = useRouter();
  const [roots, setRoots] = useState<SyncRootView[] | null>(null);
  const [entitlement, setEntitlement] = useState<EntitlementView | null>(null);
  const [job, setJob] = useState<SyncJobView | null>(null);
  const [picker, setPicker] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const isGlobal = c.scope === "GLOBAL";

  const loadRoots = useCallback(async () => {
    const r = await apiJson<{ syncRoots: SyncRootView[] }>(`/api/v1/cloud/connections/${c.id}/sync-roots`);
    setRoots(r.syncRoots);
  }, [c.id]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      apiJson<{ syncRoots: SyncRootView[] }>(`/api/v1/cloud/connections/${c.id}/sync-roots`),
      apiJson<{ entitlement: EntitlementView }>(`/api/v1/cloud/connections/${c.id}/entitlements`),
      apiJson<{ latestJob: SyncJobView | null }>(`/api/v1/cloud/connections/${c.id}/status`),
    ])
      .then(([r, e, s]) => {
        if (cancelled) return;
        setRoots(r.syncRoots);
        setEntitlement(e.entitlement);
        setJob(s.latestJob);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [c.id]);

  // Follow a running job until it finishes.
  const jobId = job && (job.status === "QUEUED" || job.status === "RUNNING") ? job.id : null;
  useEffect(() => {
    if (!jobId) return;
    const t = setInterval(() => {
      void apiJson<{ job: SyncJobView }>(`/api/v1/cloud/sync-jobs/${jobId}`)
        .then((r) => {
          setJob(r.job);
          if (r.job.status === "SUCCEEDED" || r.job.status === "FAILED") router.refresh();
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [jobId, router]);

  async function patch(data: Record<string, unknown>, ok?: string) {
    setBusy(true);
    try {
      await apiJson(`/api/v1/cloud/connections/${c.id}`, { method: "PATCH", json: data });
      if (ok) toast.success(ok);
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function startSync() {
    setBusy(true);
    try {
      const r = await apiJson<{ job: SyncJobView }>(`/api/v1/cloud/connections/${c.id}/sync`, { method: "POST" });
      setJob(r.job);
      toast.success("已开始同步");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function resume() {
    if (!job) return;
    try {
      const r = await apiJson<{ job: SyncJobView }>(`/api/v1/cloud/sync-jobs/${job.id}`, {
        method: "POST",
        json: { action: "resume" },
      });
      setJob(r.job);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function checkHealth() {
    setBusy(true);
    try {
      await apiJson(`/api/v1/cloud/connections/${c.id}/health`, { method: "POST" });
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function checkEntitlement() {
    try {
      const r = await apiJson<{ entitlement: EntitlementView }>(`/api/v1/cloud/connections/${c.id}/entitlements`, {
        method: "POST",
      });
      setEntitlement(r.entitlement);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function updateRoot(rootId: string, data: Record<string, unknown>) {
    try {
      await apiJson(`/api/v1/cloud/connections/${c.id}/sync-roots/${rootId}`, { method: "PATCH", json: data });
      await loadRoots();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function removeRoot(rootId: string) {
    try {
      await apiJson(`/api/v1/cloud/connections/${c.id}/sync-roots/${rootId}`, { method: "DELETE" });
      await loadRoots();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function disconnect() {
    setBusy(true);
    try {
      await apiJson(`/api/v1/cloud/connections/${c.id}`, { method: "DELETE" });
      toast.success("已断开连接，凭证与文件索引已删除");
      setConfirmOff(false);
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  }

  const syncing = job?.status === "QUEUED" || job?.status === "RUNNING";
  const ready = c.enabled && c.status === "CONNECTED";

  return (
    <Card data-connection={c.id} data-scope={c.scope}>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span>{c.name}</span>
          <StatusBadge status={c.status} />
          {c.simulated && <Badge variant="secondary">测试模拟</Badge>}
          <Badge variant="outline">{isGlobal ? "全局" : "个人"}</Badge>
          {!c.enabled && <Badge variant="outline">已停用</Badge>}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          {c.providerName}
          {c.providerAccountId ? ` · 账户 ${c.providerAccountId}` : ""} · 已索引 {c.fileCount} 个文件 · 最近同步{" "}
          {when(c.lastSyncedAt)}
        </p>
        {c.statusMessage && <p className="text-xs text-amber-500">{c.statusMessage}</p>}
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-health={c.health.health}>
          <span>播放源健康</span>
          <StatusBadge status={c.health.health} />
          <span>最近检测 {when(c.health.checkedAt)}</span>
          <Button size="xs" variant="ghost" disabled={busy || !c.enabled} onClick={() => void checkHealth()}>
            <RefreshCwIcon /> 立即检测
          </Button>
        </p>
        {c.health.message && c.health.health !== "HEALTHY" && (
          <p className="text-xs text-amber-500">{c.health.message}</p>
        )}
      </CardHeader>

      <CardContent className="space-y-5 text-sm">
        {/* Membership */}
        <section aria-label="会员状态" className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">会员状态</h3>
            <Badge variant={entitlement?.status === "VERIFIED" ? "default" : "outline"}>
              {entitlement ? entitlement.tierLabel : "…"}
            </Badge>
            <Button size="xs" variant="ghost" onClick={() => void checkEntitlement()}>
              <RefreshCwIcon /> 检查
            </Button>
          </div>
          {entitlement?.status === "VERIFIED" ? (
            <p className="text-xs text-muted-foreground">
              到期 {when(entitlement.expiresAt)} · 容量 {bytes(entitlement.usedBytes)} /{" "}
              {bytes(entitlement.capacityBytes)}
              {entitlement.maxResolution ? ` · 官方允许最高 ${entitlement.maxResolution}` : ""}
            </p>
          ) : (
            entitlement?.message && <p className="text-xs text-muted-foreground">{entitlement.message}</p>
          )}
          {isGlobal && (
            <p className="text-xs text-muted-foreground">管理员账户的会员权益只属于该账户，不会自动提供给其他用户。</p>
          )}
        </section>

        {/* Sync folders */}
        <section aria-label="同步目录" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">同步目录</h3>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={!ready} onClick={() => setPicker(true)}>
                <FolderPlusIcon /> 选择目录
              </Button>
              <Button
                size="sm"
                disabled={!ready || syncing || busy || (roots?.length ?? 0) === 0}
                onClick={() => void startSync()}
              >
                {syncing ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}{" "}
                {syncing ? "同步中" : "立即同步"}
              </Button>
            </div>
          </div>
          {roots && roots.length === 0 && (
            <p className="text-xs text-muted-foreground">尚未选择目录，选择后才能同步。</p>
          )}
          <ul className="space-y-1">
            {roots?.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-md border border-white/10 px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">/{r.folderPath}</span>
                <label className="flex items-center gap-1.5 text-xs">
                  <Switch
                    checked={r.recursive}
                    onCheckedChange={(v) => void updateRoot(r.id, { recursive: v })}
                    aria-label="递归扫描"
                  />
                  递归
                </label>
                <label className="flex items-center gap-1.5 text-xs">
                  <Switch
                    checked={r.enabled}
                    onCheckedChange={(v) => void updateRoot(r.id, { enabled: v })}
                    aria-label="启用该目录"
                  />
                  启用
                </label>
                {r.excludes.length > 0 && (
                  <span className="text-xs text-muted-foreground">排除 {r.excludes.join("、")}</span>
                )}
                <Button size="icon-xs" variant="ghost" aria-label="删除同步目录" onClick={() => void removeRoot(r.id)}>
                  <Trash2Icon />
                </Button>
              </li>
            ))}
          </ul>
          {job && (
            <p className="text-xs text-muted-foreground" data-sync-status={job.status}>
              最近任务：
              <StatusBadge status={job.status} /> 见到 {job.filesSeen} · 新增 {job.filesAdded} · 不可用{" "}
              {job.filesMissing} · 已匹配 {job.filesMatched}
              {job.error && <span className="ml-2 text-destructive">{job.error}</span>}
              {job.resumable && (
                <Button size="xs" variant="link" onClick={() => void resume()}>
                  从断点继续
                </Button>
              )}
            </p>
          )}
          <div className="flex items-center gap-2">
            <Label htmlFor={`interval-${c.id}`} className="text-xs">
              自动同步
            </Label>
            <select
              id={`interval-${c.id}`}
              className="h-8 rounded-md border border-white/10 bg-background px-2 text-xs"
              value={c.syncIntervalMin ? String(c.syncIntervalMin) : ""}
              disabled={busy}
              onChange={(e) =>
                void patch({ syncIntervalMin: e.target.value ? Number(e.target.value) : null }, "已保存")
              }
            >
              {INTERVALS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </section>

        {/* Administrator controls for GLOBAL sources */}
        {isGlobal && admin && (
          <section aria-label="全局发布设置" className="space-y-2">
            <h3 className="font-medium">全局播放源</h3>
            <label className="flex items-start gap-3">
              <Switch
                checked={c.sharedPlayback}
                disabled={busy}
                onCheckedChange={(v) =>
                  void patch({ sharedPlayback: v }, v ? "已允许向全站用户共享播放" : "已停止向其他用户提供该来源")
                }
                aria-label="允许共享播放"
              />
              <span>
                允许向全站用户共享播放
                <span className="block text-xs text-muted-foreground">
                  仅在云盘服务商的条款允许共享播放与商业分发时开启。管理员账户的会员权益不等于分发授权。
                </span>
              </span>
            </label>
            <div className="flex items-center gap-2">
              <Label htmlFor={`prio-${c.id}`} className="text-xs">
                来源优先级（数字越小越靠前）
              </Label>
              <Input
                id={`prio-${c.id}`}
                type="number"
                className="h-8 w-20"
                defaultValue={c.priority}
                onBlur={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isInteger(n) && n !== c.priority) void patch({ priority: n }, "已保存");
                }}
              />
            </div>
          </section>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-3">
          <label className="flex items-center gap-2 text-xs">
            <Switch
              checked={c.enabled}
              disabled={busy}
              onCheckedChange={(v) => void patch({ enabled: v })}
              aria-label="启用"
            />
            启用此账户
          </label>
          <Button size="sm" variant="destructive" onClick={() => setConfirmOff(true)}>
            断开连接
          </Button>
        </div>
      </CardContent>

      <FolderPicker connectionId={c.id} open={picker} onOpenChange={setPicker} onChanged={() => void loadRoots()} />

      <Dialog open={confirmOff} onOpenChange={setConfirmOff}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>断开 “{c.name}”？</DialogTitle>
            <DialogDescription>
              将撤销该账户的所有播放授权，并删除保存的凭证、同步目录和文件索引。作品资料、收藏与观看进度不受影响。
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmOff(false)}>
              取消
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void disconnect()}>
              确认断开
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
