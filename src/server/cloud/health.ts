// Source health: a periodic probe per media source. Framework-agnostic; the
// Prisma client, provider factory and fetch are injected so tests can drive it.
//
// One check = (1) validateConnection() with the source's own credential, and
// (2) a playback probe of one sample file (playback-probe.ts: status, Range,
// content type, HLS manifest). The outcome is stored on the source
// (health, healthCheckedAt, healthMessage, healthDetail) and the sample file
// keeps its probe result like an administrator-triggered probe.
//
// Health is informational. It labels sources in the player menu and the
// cloud pages and demotes a DOWN source in the ranking, but never makes a
// source unplayable by itself: the probe runs from the server's IP and a
// signed URL may behave differently in the viewer's browser.
import type { MediaSource, Prisma, PrismaClient, SourceHealth } from "@/generated/prisma/client";
import { probePlayback, type ProbeResult } from "../playback-probe";
import type { FetchLike } from "../metadata/tmdb-client";
import type { ConnectionResult, MediaProvider } from "../providers/types";
import { getProviderDefinition } from "../providers/registry";

type Db = PrismaClient;

export const HEALTH_LABELS: Record<SourceHealth, string> = {
  UNKNOWN: "未检测",
  HEALTHY: "正常",
  DEGRADED: "部分异常",
  DOWN: "不可用",
};

/** Consecutive failed connection checks before a source is reported DOWN. */
export const DOWN_AFTER_FAILURES = 2;

export type ConnectionCheck = { ok: boolean; message: string | null; ms: number };
export type SampleCheck = { ok: boolean; issues: string[]; status: number | null; ms: number };
export type HealthDetail = { connection: ConnectionCheck; sample: SampleCheck | null };

export type HealthOutcome = { health: SourceHealth; failures: number; message: string | null };

/**
 * Pure rule set (exported for tests):
 *  - authorisation missing / provider unsupported → DOWN at once;
 *  - connection failed → DEGRADED, DOWN after DOWN_AFTER_FAILURES in a row;
 *  - connection fine but the sample failed → DEGRADED;
 *  - otherwise HEALTHY (also when there is no file to sample).
 */
export function deriveHealth(
  detail: HealthDetail,
  previousFailures: number,
  connection?: { authorizationRequired?: boolean },
): HealthOutcome {
  if (!detail.connection.ok) {
    if (connection?.authorizationRequired) {
      return { health: "DOWN", failures: previousFailures + 1, message: "需要重新授权" };
    }
    const failures = previousFailures + 1;
    return {
      health: failures >= DOWN_AFTER_FAILURES ? "DOWN" : "DEGRADED",
      failures,
      message: detail.connection.message ?? "连接失败",
    };
  }
  if (detail.sample && !detail.sample.ok) {
    return {
      health: "DEGRADED",
      failures: previousFailures + 1,
      message: detail.sample.issues[0] ?? "样本文件检测未通过",
    };
  }
  return { health: "HEALTHY", failures: 0, message: null };
}

export type HealthDeps = {
  /** Builds the provider for a stored source (credential decrypted in memory only). */
  providerFor: (source: Pick<MediaSource, "provider" | "config" | "secrets" | "rootPath">) => MediaProvider;
  /** Origin sent with the probe (CORS check), usually BETTER_AUTH_URL. */
  origin: string;
  fetch?: FetchLike;
  now?: () => Date;
};

const clip = (s: string | null | undefined, n = 300) => (s ? s.slice(0, n) : null);

/** Can this source be probed at all? Providers without playback (or awaiting authorisation) stay UNKNOWN. */
export function probeable(provider: string): boolean {
  try {
    const caps = getProviderDefinition(provider).capabilities;
    return caps.supported && caps.playback && !caps.authorizationRequired;
  } catch {
    return false;
  }
}

async function pickSample(db: Db, sourceId: string) {
  // Mapped, present files first; the least recently probed one, so every file gets its turn.
  const files = await db.mediaFile.findMany({
    where: { sourceId, missing: false },
    orderBy: [{ probedAt: { sort: "asc", nulls: "first" } }, { titleId: { sort: "asc", nulls: "last" } }],
    take: 1,
    select: { id: true, fileKey: true, path: true, mimeType: true },
  });
  return files[0] ?? null;
}

/** Runs one health check and stores the outcome. Never throws for provider problems. */
export async function checkSourceHealth(db: Db, sourceId: string, deps: HealthDeps): Promise<HealthOutcome> {
  const now = deps.now ?? (() => new Date());
  const source = await db.mediaSource.findUniqueOrThrow({
    where: { id: sourceId },
    select: { id: true, provider: true, config: true, secrets: true, rootPath: true, healthFailures: true },
  });

  const detail: HealthDetail = { connection: { ok: false, message: null, ms: 0 }, sample: null };
  let connectionResult: ConnectionResult | null = null;
  let provider: MediaProvider | null = null;
  try {
    provider = deps.providerFor(source);
    const t0 = Date.now();
    connectionResult = await provider.validateConnection();
    detail.connection = {
      ok: connectionResult.ok,
      message: connectionResult.ok ? null : clip(connectionResult.message),
      ms: Date.now() - t0,
    };

    if (connectionResult.ok) {
      const sample = await pickSample(db, sourceId);
      if (sample) {
        const t1 = Date.now();
        let probe: ProbeResult | { ok: false; checkedAt: string; host: null; issues: string[] };
        try {
          const playback = await provider.getPlaybackSource(sample.fileKey, { ttlSec: 300 });
          probe = await probePlayback(playback.url, {
            mimeType: sample.mimeType ?? playback.mimeType,
            path: sample.path,
            origin: deps.origin,
            fetch: deps.fetch,
            timeoutMs: 8_000,
          });
        } catch (err) {
          probe = {
            ok: false,
            checkedAt: now().toISOString(),
            host: null,
            // Provider errors can quote URLs; only the message is kept, clipped.
            issues: [`无法获取播放地址：${clip((err as Error).message, 120)}`],
          };
        }
        detail.sample = {
          ok: probe.ok,
          issues: probe.issues.slice(0, 5),
          status: "status" in probe ? probe.status : null,
          ms: Date.now() - t1,
        };
        await db.mediaFile.update({
          where: { id: sample.id },
          data: { probe: probe as unknown as Prisma.InputJsonValue, probedAt: now() },
        });
      }
    }
  } catch (err) {
    detail.connection = { ok: false, message: clip((err as Error).message), ms: 0 };
  } finally {
    await provider?.disconnect().catch(() => {});
  }

  const outcome = deriveHealth(
    detail,
    source.healthFailures,
    connectionResult && !connectionResult.ok ? connectionResult : undefined,
  );
  await db.mediaSource.update({
    where: { id: sourceId },
    data: {
      health: outcome.health,
      healthFailures: outcome.failures,
      healthMessage: outcome.message,
      healthCheckedAt: now(),
      healthDetail: detail as unknown as Prisma.InputJsonValue,
    },
  });
  return outcome;
}

export const DEFAULT_HEALTH_INTERVAL_MIN = 30;
export const DEFAULT_HEALTH_BATCH = 20;

/**
 * Sources whose last check is older than the interval (or never ran), oldest
 * first: enabled, connected-looking sources of providers that can be probed.
 */
export async function dueHealthChecks(
  db: Db,
  opts: { intervalMin?: number; limit?: number; now?: Date } = {},
): Promise<{ id: string }[]> {
  const now = opts.now ?? new Date();
  const before = new Date(now.getTime() - (opts.intervalMin ?? DEFAULT_HEALTH_INTERVAL_MIN) * 60_000);
  const candidates = await db.mediaSource.findMany({
    where: {
      enabled: true,
      status: { notIn: ["DISCONNECTED", "UNSUPPORTED", "AUTHORIZATION_REQUIRED"] },
      OR: [{ healthCheckedAt: null }, { healthCheckedAt: { lt: before } }],
    },
    orderBy: [{ healthCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
    take: (opts.limit ?? DEFAULT_HEALTH_BATCH) * 3,
    select: { id: true, provider: true },
  });
  return candidates.filter((c) => probeable(c.provider)).slice(0, opts.limit ?? DEFAULT_HEALTH_BATCH);
}

/** Checks the due sources one after another (a slow drive must not starve the rest of the batch). */
export async function runHealthChecks(
  db: Db,
  deps: HealthDeps,
  opts: { intervalMin?: number; limit?: number } = {},
): Promise<{ checked: number; failed: number }> {
  const due = await dueHealthChecks(db, { ...opts, now: deps.now?.() });
  let failed = 0;
  for (const { id } of due) {
    try {
      const r = await checkSourceHealth(db, id, deps);
      if (r.health !== "HEALTHY") failed++;
    } catch {
      failed++;
    }
  }
  return { checked: due.length, failed };
}

export type HealthView = {
  health: SourceHealth;
  label: string;
  checkedAt: string | null;
  message: string | null;
};

export function toHealthView(row: {
  health: SourceHealth;
  healthCheckedAt: Date | null;
  healthMessage: string | null;
}): HealthView {
  return {
    health: row.health,
    label: HEALTH_LABELS[row.health],
    checkedAt: row.healthCheckedAt ? row.healthCheckedAt.toISOString() : null,
    message: row.healthMessage,
  };
}
