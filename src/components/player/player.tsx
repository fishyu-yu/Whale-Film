"use client";

import "@videojs/react/video/skin.css";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangleIcon, RotateCwIcon, SkipForwardIcon } from "lucide-react";
import { HlsJsVideo } from "@videojs/react/media/hlsjs-video";
import { Video, VideoPlayer, VideoSkin } from "@videojs/react/video";
import { Button } from "@/components/ui/button";

// Playback UI is Video.js 10 (Apache-2.0); HLS is handled by its hls.js
// adapter. This component only adds CineFlow behaviour: playback grants,
// resume, progress reporting and recovery from expired/failed sources.

type Grant = { url: string; mimeType: string; expiresAt: string; fileId: string };

type Props = {
  titleId: string;
  episodeId?: string | null;
  label: string;
  startAt: number;
  next?: { href: string; label: string } | null;
};

const SAVE_EVERY_SEC = 10;
const MAX_AUTO_RECOVER = 2;

async function requestGrant(titleId: string, episodeId?: string | null): Promise<Grant> {
  const res = await fetch("/api/playback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ titleId, episodeId }),
  });
  if (res.status === 401) throw new Error("登录已过期，请重新登录后播放。");
  if (res.status === 404) throw new Error("该作品暂时没有可播放的文件。");
  if (!res.ok) throw new Error("获取播放地址失败，请稍后重试。");
  return res.json();
}

export function Player({ titleId, episodeId, label, startAt, next }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // attempt is part of the media key so a re-issued grant always remounts the element.
  const [grant, setGrant] = useState<(Grant & { attempt: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const resumeAt = useRef(startAt);
  const lastSaved = useRef(-1);
  const recoveries = useRef(0);

  const load = useCallback(async () => {
    setError(null);
    try {
      const g = await requestGrant(titleId, episodeId);
      setGrant((prev) => ({ ...g, attempt: (prev?.attempt ?? 0) + 1 }));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [titleId, episodeId]);

  useEffect(() => {
    // Fetch the grant once per title/episode; state updates happen after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const save = useCallback(
    (beacon = false) => {
      const v = videoRef.current;
      if (!v || !Number.isFinite(v.currentTime) || v.currentTime < 1) return;
      const payload = JSON.stringify({
        titleId,
        episodeId: episodeId ?? null,
        positionSec: v.currentTime,
        durationSec: Number.isFinite(v.duration) ? v.duration : null,
      });
      lastSaved.current = v.currentTime;
      if (beacon && navigator.sendBeacon) {
        navigator.sendBeacon("/api/progress", new Blob([payload], { type: "application/json" }));
      } else {
        void fetch("/api/progress", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        });
      }
    },
    [titleId, episodeId],
  );

  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && save(true);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
      save(true);
    };
  }, [save]);

  const onError = useCallback(async () => {
    const v = videoRef.current;
    if (v && v.currentTime > 0) resumeAt.current = v.currentTime;
    // Expired tokens / presigned URLs and transient network errors: get a
    // fresh grant and resume where we were, a limited number of times.
    if (recoveries.current < MAX_AUTO_RECOVER) {
      recoveries.current++;
      await load();
      return;
    }
    setError("视频加载失败。来源可能暂时不可用。");
  }, [load]);

  const common = {
    ref: videoRef,
    src: grant?.url,
    autoPlay: true,
    playsInline: true,
    onLoadedMetadata: () => {
      const v = videoRef.current;
      if (v && resumeAt.current > 0 && resumeAt.current < (v.duration || Infinity)) v.currentTime = resumeAt.current;
    },
    onPlaying: () => {
      recoveries.current = 0;
    },
    onTimeUpdate: () => {
      const v = videoRef.current;
      if (v && Math.abs(v.currentTime - lastSaved.current) >= SAVE_EVERY_SEC) save();
    },
    onPause: () => save(),
    onEnded: () => {
      save();
      setEnded(true);
    },
    onError: () => void onError(),
  };

  const isHls = grant?.mimeType.includes("mpegurl") ?? false;

  return (
    <div className="relative mx-auto w-full max-w-screen-xl overflow-hidden bg-black md:rounded-lg">
      <VideoPlayer title={label}>
        <VideoSkin style={{ width: "100%", aspectRatio: "16 / 9" }}>
          {grant &&
            (isHls ? <HlsJsVideo key={grant.attempt} {...common} /> : <Video key={grant.attempt} {...common} />)}
        </VideoSkin>
      </VideoPlayer>

      {error && (
        <div
          role="alert"
          className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/85 p-6 text-center"
        >
          <AlertTriangleIcon className="size-10 text-primary" />
          <p className="max-w-md">{error}</p>
          <Button
            variant="secondary"
            onClick={() => {
              recoveries.current = 0;
              void load();
            }}
          >
            <RotateCwIcon /> 重试
          </Button>
        </div>
      )}

      {ended && next && (
        <div className="absolute right-4 bottom-20 z-10">
          <Button asChild>
            <Link href={next.href}>
              <SkipForwardIcon /> 下一集：{next.label}
            </Link>
          </Button>
        </div>
      )}
    </div>
  );
}
