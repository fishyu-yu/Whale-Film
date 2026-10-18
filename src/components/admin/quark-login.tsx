"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { quarkBeginLogin, quarkPollLogin } from "@/app/(console)/admin/actions";
import { Button } from "@/components/ui/button";

type Session = { qrData: string; queryToken: string; deviceId: string };

const POLL_MS = 2500;
const EXPIRE_MS = 5 * 60 * 1000;

/** Scan-to-login for the Quark source: shows the QR code and polls until confirmed. */
export function QuarkLogin({ sourceId, loggedIn }: { sourceId: string; loggedIn: boolean }) {
  const [session, setSession] = useState<Session | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const startedAt = useRef(0);

  useEffect(() => {
    if (!session) return;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      if (Date.now() - startedAt.current > EXPIRE_MS) {
        setSession(null);
        setMessage("二维码已过期，请重新获取");
        return;
      }
      const res = await quarkPollLogin(sourceId, session.queryToken, session.deviceId);
      if (stopped) return;
      if (res.state === "done") {
        setSession(null);
        setMessage(null);
        toast.success("夸克网盘登录成功");
      } else if (res.state === "error") {
        setSession(null);
        setMessage(res.message);
      } else {
        timer = setTimeout(tick, POLL_MS);
      }
    };
    let timer = setTimeout(tick, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [session, sourceId]);

  const begin = () =>
    start(async () => {
      setMessage(null);
      const res = await quarkBeginLogin(sourceId);
      if (!res.ok) return setMessage(res.message);
      startedAt.current = Date.now();
      setSession(res);
    });

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {loggedIn ? "已登录。如需更换账号或令牌失效，可重新扫码。" : "尚未登录。"}
        用夸克 App 扫描二维码并在手机上确认。
      </p>
      {session && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          alt="夸克登录二维码"
          width={230}
          height={230}
          className="rounded bg-white p-2"
          src={`data:image/jpeg;base64,${session.qrData}`}
        />
      )}
      {session && <p className="text-xs text-muted-foreground">等待扫码确认…（5 分钟内有效）</p>}
      {message && <p className="text-sm text-destructive">{message}</p>}
      <Button type="button" onClick={begin} disabled={pending} variant={loggedIn ? "outline" : "default"}>
        {session ? "重新获取二维码" : loggedIn ? "重新扫码登录" : "扫码登录"}
      </Button>
    </div>
  );
}
