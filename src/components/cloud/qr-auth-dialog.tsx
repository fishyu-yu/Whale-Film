"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  CheckCircle2Icon,
  Loader2Icon,
  RefreshCwIcon,
  ScanLineIcon,
  TriangleAlertIcon,
  XCircleIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError, apiJson } from "./api";

// Reusable QR authorisation dialog (administrator console and personal centre).
// Every state shown here comes from a real authorisation session on the
// server (/api/v1/cloud/auth/*). The development-only mock flow is labelled
// "测试模拟" and offers buttons that play the phone; nothing here can fake a
// real account: a provider without an official mechanism (Quark) ends in
// UNSUPPORTED and never produces a code or a connection.

export type DialogStatus =
  | "IDLE"
  | "GENERATING"
  | "WAITING"
  | "SCANNED"
  | "CONFIRMING"
  | "SUCCESS"
  | "EXPIRED"
  | "CANCELLED"
  | "FAILED"
  | "UNSUPPORTED";

export type AuthProviderInfo = {
  id: string;
  displayName: string;
  availability: { available: true; simulated?: boolean } | { available: false; reason: string; message: string };
};

type Session = {
  id: string;
  provider: string;
  status: Exclude<DialogStatus, "IDLE" | "GENERATING">;
  expiresAt: string;
  message: string | null;
  connectionId: string | null;
  qrPayload?: string;
  simulated?: boolean;
};

const PENDING: DialogStatus[] = ["WAITING", "SCANNED", "CONFIRMING"];
const POLL_MS = 2000;

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: "PRIVATE" | "GLOBAL";
  providers: AuthProviderInfo[];
  /** Called once with the new connection id when authorisation succeeds. */
  onConnected: (connectionId: string) => void;
};

export function QrAuthDialog({ open, onOpenChange, scope, providers, onConnected }: Props) {
  const [status, setStatus] = useState<DialogStatus>("IDLE");
  const [session, setSession] = useState<Session | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const sessionRef = useRef<Session | null>(null);
  const reported = useRef(false);

  const apply = useCallback((s: Session) => {
    sessionRef.current = s;
    setNow(Date.now());
    setSession(s);
    setStatus(s.status);
    if (s.qrPayload) setQr(s.qrPayload);
  }, []);

  const start = useCallback(
    async (id: string) => {
      setProviderId(id);
      setStatus("GENERATING");
      setError(null);
      setQr(null);
      reported.current = false;
      try {
        const res = await apiJson<{ session: Session }>("/api/v1/cloud/auth/start", {
          method: "POST",
          json: { provider: id, scope },
        });
        apply(res.session);
      } catch (e) {
        setError((e as ApiError).message);
        setStatus("FAILED");
      }
    },
    [apply, scope],
  );

  const poll = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    try {
      const res = await apiJson<{ session: Session }>(`/api/v1/cloud/auth/${current.id}/status`);
      setError(null);
      apply(res.session);
      if (res.session.status === "SUCCESS" && res.session.connectionId && !reported.current) {
        reported.current = true;
        onConnected(res.session.connectionId);
      }
    } catch (e) {
      // A dropped connection must not look like a failed authorisation: keep waiting and say so.
      if (e instanceof ApiError && e.code === "NETWORK") setError(e.message);
      else {
        setError((e as Error).message);
        setStatus("FAILED");
      }
    }
  }, [apply, onConnected]);

  // Poll while a code is live.
  useEffect(() => {
    if (!open || !PENDING.includes(status)) return;
    const t = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(t);
  }, [open, status, poll]);

  // Countdown clock.
  useEffect(() => {
    if (!open || !PENDING.includes(status)) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open, status]);

  // Close automatically after success.
  useEffect(() => {
    if (status !== "SUCCESS") return;
    const t = setTimeout(() => onOpenChange(false), 1500);
    return () => clearTimeout(t);
  }, [status, onOpenChange]);

  const cancelPending = useCallback(async () => {
    const current = sessionRef.current;
    if (current && PENDING.includes(current.status)) {
      await apiJson(`/api/v1/cloud/auth/${current.id}/cancel`, { method: "POST" }).catch(() => {});
    }
  }, []);

  const reset = useCallback(() => {
    sessionRef.current = null;
    setSession(null);
    setQr(null);
    setProviderId(null);
    setError(null);
    setStatus("IDLE");
  }, []);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      void cancelPending();
      reset();
    }
    onOpenChange(next);
  };

  const secondsLeft = session ? Math.max(0, Math.round((new Date(session.expiresAt).getTime() - now) / 1000)) : 0;
  const simulated = !!session?.simulated;

  const mock = async (step: "scan" | "confirm") => {
    if (!session) return;
    try {
      const res = await apiJson<{ session: Session }>(`/api/v1/cloud/auth/${session.id}/mock`, {
        method: "POST",
        json: { step },
      });
      apply(res.session);
      if (res.session.status === "SUCCESS" && res.session.connectionId && !reported.current) {
        reported.current = true;
        onConnected(res.session.connectionId);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md" data-qr-status={status}>
        <DialogHeader>
          <DialogTitle>{scope === "GLOBAL" ? "添加全局云盘账户" : "连接云盘账户"}</DialogTitle>
          <DialogDescription>
            使用云盘官方手机客户端扫码，并在官方界面确认授权。Whale-Film 不会要求你输入密码或复制 Cookie。
          </DialogDescription>
        </DialogHeader>

        {status === "IDLE" && (
          <ul className="space-y-2" aria-label="选择云盘">
            {providers.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => void start(p.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-white/10 px-4 py-3 text-left hover:bg-white/5"
                >
                  <span>
                    <span className="font-medium">{p.displayName}</span>
                    {!p.availability.available && (
                      <span className="mt-1 block text-xs text-muted-foreground">等待官方授权，暂不可用</span>
                    )}
                  </span>
                  {p.availability.available ? (
                    <Badge variant="secondary">{p.availability.simulated ? "测试模拟" : "可用"}</Badge>
                  ) : (
                    <Badge variant="outline">BLOCKED_BY_EXTERNAL_AUTHORIZATION</Badge>
                  )}
                </button>
              </li>
            ))}
            {providers.length === 0 && <li className="text-sm text-muted-foreground">没有可用的云盘提供方。</li>}
          </ul>
        )}

        {status === "GENERATING" && (
          <div className="flex flex-col items-center gap-3 py-10" role="status">
            <Loader2Icon className="size-8 animate-spin text-muted-foreground" aria-hidden />
            <p className="text-sm text-muted-foreground">正在生成二维码…</p>
          </div>
        )}

        {PENDING.includes(status) && qr && (
          <div className="flex flex-col items-center gap-3" role="status" aria-live="polite">
            <div className="rounded-xl bg-white p-3">
              <QRCodeSVG value={qr} size={192} marginSize={0} title="云盘授权二维码" />
            </div>
            {simulated && <Badge variant="secondary">测试模拟 · 不是真实授权</Badge>}
            <p className="text-center text-sm">
              {status === "WAITING" && "请使用手机客户端扫描二维码"}
              {status === "SCANNED" && "已扫码，请在手机上确认授权"}
              {status === "CONFIRMING" && "正在完成授权…"}
            </p>
            <p className="text-xs text-muted-foreground tabular-nums" data-testid="qr-countdown">
              二维码 {secondsLeft} 秒后过期
            </p>
            {simulated && (
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={status !== "WAITING"} onClick={() => void mock("scan")}>
                  <ScanLineIcon /> 模拟手机扫码
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={status === "WAITING"}
                  onClick={() => void mock("confirm")}
                >
                  模拟确认授权
                </Button>
              </div>
            )}
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => providerId && void cancelPending().then(() => start(providerId))}
              >
                <RefreshCwIcon /> 刷新二维码
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await cancelPending();
                  setStatus("CANCELLED");
                }}
              >
                取消
              </Button>
            </div>
          </div>
        )}

        {status === "SUCCESS" && (
          <div className="flex flex-col items-center gap-3 py-8" role="status">
            <CheckCircle2Icon className="size-10 text-green-500" aria-hidden />
            <p className="font-medium">授权成功，账户已连接</p>
          </div>
        )}

        {(status === "EXPIRED" || status === "CANCELLED") && (
          <div className="flex flex-col items-center gap-3 py-8" role="status">
            <XCircleIcon className="size-10 text-muted-foreground" aria-hidden />
            <p className="text-sm">{status === "EXPIRED" ? "二维码已过期" : "已取消授权"}</p>
            <Button onClick={() => providerId && void start(providerId)}>
              <RefreshCwIcon /> 重新生成二维码
            </Button>
          </div>
        )}

        {status === "UNSUPPORTED" && (
          <Alert role="status">
            <TriangleAlertIcon />
            <AlertTitle>暂时无法连接</AlertTitle>
            <AlertDescription>{session?.message ?? "该云盘尚未提供官方授权方式。"}</AlertDescription>
          </Alert>
        )}

        {(status === "UNSUPPORTED" || status === "CANCELLED" || status === "EXPIRED") && (
          <Button variant="ghost" size="sm" className="self-start" onClick={reset}>
            选择其他云盘
          </Button>
        )}

        {status === "FAILED" && (
          <div className="space-y-3">
            <Alert variant="destructive" role="alert">
              <TriangleAlertIcon />
              <AlertTitle>连接失败</AlertTitle>
              <AlertDescription>{error ?? session?.message ?? "授权没有完成，请重试。"}</AlertDescription>
            </Alert>
            <Button onClick={() => (providerId ? void start(providerId) : reset())}>重试</Button>
          </div>
        )}

        {error && PENDING.includes(status) && (
          <p className="text-center text-xs text-amber-500" role="alert">
            {error} 正在重试…
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
