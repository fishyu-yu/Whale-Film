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
  /** Every playable source of this item (the active one first). */
  sources: { fileId: string; label: string; provider: string }[];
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
  /** Plays an episode of a TVBox site that is not in the library (no progress is stored for it). */
  tvbox?: { siteId: string; vodId: string; line: number; episode: number };
};

const SAVE_EVERY_SEC = 10;
const MAX_AUTO_RECOVER = 2;

async function requestTvboxGrant(tvbox: NonNullable<Props["tvbox"]>): Promise<Grant> {
  const res = await fetch("/api/tvbox/play", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(tvbox),
  });
  if (res.ok) {
    const g = (await res.json()) as Pick<Grant, "url" | "mimeType" | "expiresAt">;
    return {
      ...g,
      fileId: "tvbox",
      sessionId: "",
      support: g.mimeType.includes("mpegurl") ? "hls" : "native",
      sources: [],
    };
  }
  const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  throw new PlaybackError(body?.message ?? "获取播放地址失败，请稍后重试。", body?.error ?? "UNKNOWN");
}

async function requestGrant(titleId: string, episodeId?: string | null, fileId?: string | null): Promise<Grant> {
  const res = await fetch("/api/playback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ titleId, episodeId, fileId }),
  });
  if (res.ok) return res.json();
  const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  // The API returns a playback error code and a Chinese message.
  throw new PlaybackError(body?.message ?? "获取播放地址失败，请稍后重试。", body?.error ?? "UNKNOWN");
}

export function Player({ titleId, episodeId, label, startAt, next, tvbox }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // attempt is part of the media key so a re-issued grant always remounts the element.
  const [grant, setGrant] = useState<(Grant & { attempt: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  // Browsers may refuse to start playback (or audio) without a click: say so instead of showing a dead player.
  const [blocked, setBlocked] = useState(false);
  const [silent, setSilent] = useState(false);
  const resumeAt = useRef(startAt);
  const lastSaved = useRef(-1);
  const recoveries = useRef(0);
  // The source the viewer picked (null = server default). Kept in a ref so recovery reloads stay on it.
  const picked = useRef<string | null>(null);
  // Sources whose real format is only known when playing (TVBox spiders): a "video/mp4" guess that fails to parse
  // is retried once with the HLS player before the source is given up on.
  const [hlsForced, setHlsForced] = useState<string[]>([]);
  const hlsProbed = useRef<Set<string>>(new Set());
  // Sources that failed for this item; the error panel offers the next one instead of "retry" only.
  const [tried, setTried] = useState<string[]>([]);

  const load = useCallback(async () => {
    setError(null);
    setErrorCode(null);
    try {
      const g = tvbox ? await requestTvboxGrant(tvbox) : await requestGrant(titleId, episodeId, picked.current);
      setGrant((prev) => ({ ...g, attempt: (prev?.attempt ?? 0) + 1 }));
    } catch (e) {
      setError((e as Error).message);
      setErrorCode(e instanceof PlaybackError ? e.code : null);
    }
  }, [titleId, episodeId, tvbox]);

  useEffect(() => {
    // Fetch the grant once per title/episode; state updates happen after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const save = useCallback(
    (beacon = false) => {
      const v = videoRef.current;
      if (tvbox || !v || !Number.isFinite(v.currentTime) || v.currentTime < 1) return;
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
    [titleId, episodeId, tvbox],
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
    if (grant && v?.error?.code === 4 && !grant.mimeType.includes("mpegurl") && !hlsProbed.current.has(grant.fileId)) {
      hlsProbed.current.add(grant.fileId);
      // Not decodable as the guessed type: ask the relay what it really serves. Only a genuine HLS playlist switches
      // to the HLS player; an error response (dead upstream) goes through the normal failure handling below.
      const probe = await fetch(grant.url, { headers: { Range: "bytes=0-0" } }).catch(() => null);
      const isPlaylist = !!probe?.ok && /mpegurl/i.test(probe.headers.get("content-type") ?? "");
      void probe?.body?.cancel();
      if (isPlaylist) {
        setHlsForced((h) => [...h, grant.fileId]);
        setGrant({ ...grant, attempt: grant.attempt + 1 });
        return;
      }
    }
    // Expired tokens / presigned URLs and transient network errors: get a
    // fresh grant and resume where we were, a limited number of times.
    if (recoveries.current < MAX_AUTO_RECOVER) {
      recoveries.current++;
      await load();
      return;
    }
    if (grant) setTried((t) => [...t, grant.fileId]);
    // This source is dead: move on to the next one automatically (the source bar shows which one plays).
    const nextSource = grant?.sources.find((s) => s.fileId !== grant.fileId && !tried.includes(s.fileId));
    if (nextSource) {
      picked.current = nextSource.fileId;
      recoveries.current = 0;
      await load();
      return;
    }
    setError(
      grant?.support === "maybe"
        ? "视频加载失败：该文件为 MKV / MOV 格式，当前浏览器可能无法解码。"
        : "视频加载失败。来源可能暂时不可用。",
    );
  }, [load, grant, tried]);

  const common = {
    ref: videoRef,
    src: grant?.url,
    autoPlay: true,
    playsInline: true,
    onLoadedMetadata: () => {
      const v = videoRef.current;
      if (!v) return;
      if (resumeAt.current > 0 && resumeAt.current < (v.duration || Infinity)) v.currentTime = resumeAt.current;
      v.muted = false;
    },
    onCanPlay: () => {
      const v = videoRef.current;
      if (v?.paused && !v.ended) {
        v.play().catch((e: unknown) => {
          if ((e as Error)?.name === "NotAllowedError") setBlocked(true);
        });
      }
    },
    onPlaying: () => {
      recoveries.current = 0;
      setBlocked(false);
      setSilent(!!videoRef.current?.muted);
    },
    onVolumeChange: () => {
      const v = videoRef.current;
      if (v && !v.muted && v.volume > 0) setSilent(false);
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

  /** Switches source and resumes at the current position (progress is saved first). */
  const switchTo = useCallback(
    (fileId: string) => {
      const v = videoRef.current;
      if (v && Number.isFinite(v.currentTime) && v.currentTime > 0) {
        resumeAt.current = v.currentTime;
        save();
      }
      picked.current = fileId;
      recoveries.current = 0;
      setEnded(false);
      void load();
    },
    [load, save],
  );
  const alternatives = (grant?.sources ?? []).filter((s) => s.fileId !== grant?.fileId);
  const untried = alternatives.find((s) => !tried.includes(s.fileId));

  const isHls = (grant?.mimeType.includes("mpegurl") ?? false) || (!!grant && hlsForced.includes(grant.fileId));

  return (
    <div className="player-shell">
      <VideoPlayer title={label}>
        <VideoSkin style={{ width: "100%", aspectRatio: "16 / 9" }}>
          {grant &&
            (isHls ? <HlsJsVideo key={grant.attempt} {...common} /> : <Video key={grant.attempt} {...common} />)}
        </VideoSkin>
      </VideoPlayer>

      {blocked && !error && (
        <button
          type="button"
          className="player-start"
          onClick={() => {
            const v = videoRef.current;
            if (!v) return;
            v.muted = false;
            void v.play().then(() => setBlocked(false));
          }}
        >
          <span className="material-icons-round" aria-hidden="true">
            play_arrow
          </span>
          点击播放
        </button>
      )}

      {silent && !error && (
        <button
          type="button"
          className="player-unmute"
          onClick={() => {
            const v = videoRef.current;
            if (!v) return;
            v.muted = false;
            if (v.volume === 0) v.volume = 1;
            setSilent(false);
          }}
        >
          <span className="material-icons-round" aria-hidden="true">
            volume_off
          </span>
          当前静音，点击开启声音
        </button>
      )}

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
          {untried && (
            <button type="button" className="btn btn-info" onClick={() => switchTo(untried.fileId)}>
              <span className="material-icons-round" aria-hidden="true">
                swap_horiz
              </span>
              换个来源：{untried.label}
            </button>
          )}
        </div>
      )}

      {grant && grant.sources.length > 1 && (
        <div className="player-sources" role="group" aria-label="播放来源">
          <span className="player-sources-label">来源</span>
          {grant.sources.map((s) => (
            <button
              key={s.fileId}
              type="button"
              className={`player-source${s.fileId === grant.fileId ? " is-active" : ""}`}
              aria-pressed={s.fileId === grant.fileId}
              onClick={() => s.fileId !== grant.fileId && switchTo(s.fileId)}
            >
              {s.label}
            </button>
          ))}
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
  );
}
