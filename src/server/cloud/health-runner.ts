import "server-only";
import { db } from "@/lib/db";
import {
  checkSourceHealth,
  DEFAULT_HEALTH_BATCH,
  DEFAULT_HEALTH_INTERVAL_MIN,
  runHealthChecks,
  type HealthDeps,
} from "./health";
import { providerForSource } from "./provider-factory";

/** Production wiring: stored credentials, this site's origin for the CORS check. */
export function defaultHealthDeps(): HealthDeps {
  return {
    providerFor: providerForSource,
    origin: new URL(process.env.BETTER_AUTH_URL ?? "http://localhost:3000").origin,
  };
}

const positiveInt = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/** Scheduled pass (cron route): due sources only, bounded per run. */
export function runScheduledHealthChecks() {
  return runHealthChecks(db, defaultHealthDeps(), {
    intervalMin: positiveInt(process.env.HEALTH_CHECK_INTERVAL_MIN, DEFAULT_HEALTH_INTERVAL_MIN),
    limit: positiveInt(process.env.HEALTH_CHECK_BATCH, DEFAULT_HEALTH_BATCH),
  });
}

export const checkOneSource = (sourceId: string) => checkSourceHealth(db, sourceId, defaultHealthDeps());
