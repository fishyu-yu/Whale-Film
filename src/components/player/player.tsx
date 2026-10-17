"use client";

import "@videojs/react/video/skin.css";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { HlsJsVideo } from "@videojs/react/media/hlsjs-video";
import { Video, VideoPlayer, VideoSkin } from "@videojs/react/video";

// Styled by .player-* rules in src/styles/site/bridge.css.
// Playback UI is Video.js 10 (Apache-2.0); HLS is handled by its hls.js
// adapter. This component only adds CineFlow behaviour: playback grants,
// resume, progress reporting and recovery from expired/failed sources.

type Grant = {
  url: string;
  mimeType: string;
  expiresAt: string;
  fileId: string;
  sessionId: string;
  /** "maybe": container only some browsers decode (mkv, mov). */
  support: "native" | "hls" | "maybe";
};

/** Error with the server's playback error code (MEDIA_NOT_FOUND, ...). */
class PlaybackError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

type Props = {
  titleId: string;
  episodeId?: string | null;
  label: string;
  startAt: number;
  next?: { href: string; label: string } | null;
};

const SAVE_EVERY_SEC = 10;
const MAX_AUTO_RECOVER = 2;

/** A playback source offered to this viewer (GET /api/v1/titles|episodes/<id>/sources). */
type SourceOption = {
  fileId: string;
  kind: "own" | "global";
  label: string;
  resolutionLabel: string | null;
  container: string | null;
  support: "native" | "hls" | "maybe" | "unsupported";
  playable: boolean;
  reasonMessage: string | null;
  preferred: boolean;
  health: "UNKNOWN" | "HEALTHY" | "DEGRADED" | "DOWN";
};

const HEALTH_NOTE: Partial<Record<SourceOption["health"], string>> = {
  DEGRADED: "最近检测部分异常",
  DOWN: "最近检测不可用，可能无法播放",
};

async function requestGrant(
  titleId: string,
  episodeId?: string | null,
  choice: { fileId?: string | null; previousSessionId?: string | null } = {},
): Promise<Grant> {
  const res = await fetch("/api/playback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ titleId, episodeId, fileId: choice.fileId, previousSessionId: choice.previousSessionId }),
  });
  if (res.ok) return res.json();
  const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  // The API returns a playback error code and a Chinese message.
  throw new PlaybackError(body?.message ?? "获取播放地址失败，请稍后重试。", body?.error ?? "UNKNOWN");
}

export function Player({ titleId, episodeId, label, startAt, next }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // attempt is part of the media key so a re-issued grant always remounts the element.
  const [grant, setGrant] = useState<(Grant & { attempt: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [sources, setSources] = useState<SourceOption[] | null>(null);
  const chosen = useRef<string | null>(null);
  const resumeAt = useRef(startAt);
  const lastSaved = useRef(-1);
  const recoveries = useRef(0);

  const load = useCallback(
    async (previousSessionId?: string | null) => {
      setError(null);
      setErrorCode(null);
      try {
        const g = await requestGrant(titleId, episodeId, { fileId: chosen.current, previousSessionId });
        setGrant((prev) => ({ ...g, attempt: (prev?.attempt ?? 0) + 1 }));
      } catch (e) {
        setError((e as Error).message);
        setErrorCode(e instanceof PlaybackError ? e.code : null);
      }
    },
    [titleId, episodeId],
  );

  useEffect(() => {
    // Fetch the grant once per title/episode; state updates happen after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // The sources this viewer may use, from real data: their own drives and shared global ones.
  useEffect(() => {
    let cancelled = false;
    const url = episodeId ? `/api/v1/episodes/${episodeId}/sources` : `/api/v1/titles/${titleId}/sources`;
    fetch(url, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { sources?: SourceOption[] } | null) => {
        if (!cancelled) setSources(body?.sources ?? []);
      })
      .catch(() => !cancelled && setSources([]));
    return () => {
      cancelled = true;
    };
  }, [titleId, episodeId]);

  /** Switch source: same work and episode, keep the current time, re-authorise on the server. */
  const switchSource = useCallback(
    async (fileId: string) => {
      const v = videoRef.current;
      if (v && v.currentTime > 0) resumeAt.current = v.currentTime;
      chosen.current = fileId;
      recoveries.current = 0;
      await load(grant?.sessionId);
    },
    [load, grant?.sessionId],
  );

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
    setError(
      grant?.support === "maybe"
        ? "视频加载失败：该文件为 MKV / MOV 格式，当前浏览器可能无法解码。"
        : "视频加载失败。来源可能暂时不可用。",
    );
  }, [load, grant?.support]);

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
    <>
      <div className="player-shell">
        <VideoPlayer title={label}>
          <VideoSkin style={{ width: "100%", aspectRatio: "16 / 9" }}>
            {grant &&
              (isHls ? <HlsJsVideo key={grant.attempt} {...common} /> : <Video key={grant.attempt} {...common} />)}
          </VideoSkin>
        </VideoPlayer>

        {error && (
          <div role="alert" className="player-error" data-error-code={errorCode ?? undefined}>
            <span className="material-icons-round" aria-hidden="true">
              error_outline
            </span>
            <p>{error}</p>
            <button
              type="button"
              className="btn btn-info"
              onClick={() => {
                recoveries.current = 0;
                void load();
              }}
            >
              <span className="material-icons-round" aria-hidden="true">
                refresh
              </span>
              重试
            </button>
          </div>
        )}

        {ended && next && (
          <div className="player-next">
            <Link className="btn btn-play" href={next.href}>
              <span className="material-icons-round" aria-hidden="true">
                skip_next
              </span>
              下一集：{next.label}
            </Link>
          </div>
        )}
      </div>
      {sources && sources.length > 0 && (
        <div className="player-sources" role="group" aria-label="播放源">
          <span className="player-sources-label">播放源</span>
          {sources.map((s) => {
            const current = grant?.fileId === s.fileId;
            return (
              <button
                key={s.fileId}
                type="button"
                className="player-source"
                data-kind={s.kind}
                aria-current={current ? "true" : undefined}
                disabled={!s.playable}
                title={s.reasonMessage ?? undefined}
                onClick={() => !current && void switchSource(s.fileId)}
              >
                <span>
                  {s.label} — {s.resolutionLabel ?? "清晰度未知"}
                  {s.container ? ` · ${s.container.toUpperCase()}` : ""}
                </span>
                {!s.playable && s.reasonMessage && <small className="player-source-reason">{s.reasonMessage}</small>}
                {s.playable && s.support === "maybe" && <small>部分浏览器可能无法解码</small>}
                {s.playable && HEALTH_NOTE[s.health] && (
                  <small className="player-source-health" data-health={s.health}>
                    {HEALTH_NOTE[s.health]}
                  </small>
                )}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
