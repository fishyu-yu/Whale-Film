import { describe, expect, it } from "vitest";
import { DOWN_AFTER_FAILURES, deriveHealth, type HealthDetail } from "../health";
import { rankSources, type ResolvedSource } from "../source-resolver";

const ok: HealthDetail = { connection: { ok: true, message: null, ms: 5 }, sample: null };
const bad = (message: string): HealthDetail => ({ connection: { ok: false, message, ms: 5 }, sample: null });

describe("deriveHealth", () => {
  it("is healthy when the connection works, with or without a sample", () => {
    expect(deriveHealth(ok, 3)).toEqual({ health: "HEALTHY", failures: 0, message: null });
    expect(deriveHealth({ ...ok, sample: { ok: true, issues: [], status: 206, ms: 9 } }, 1)).toEqual({
      health: "HEALTHY",
      failures: 0,
      message: null,
    });
  });

  it("degrades on the first failed connection and goes DOWN after repeated ones", () => {
    expect(deriveHealth(bad("timeout"), 0)).toEqual({ health: "DEGRADED", failures: 1, message: "timeout" });
    expect(deriveHealth(bad("timeout"), DOWN_AFTER_FAILURES - 1).health).toBe("DOWN");
    expect(deriveHealth(bad("timeout"), 5)).toMatchObject({ health: "DOWN", failures: 6 });
  });

  it("is DOWN at once when authorisation is gone", () => {
    expect(deriveHealth(bad("expired"), 0, { authorizationRequired: true })).toMatchObject({
      health: "DOWN",
      message: "需要重新授权",
    });
  });

  it("marks a failing sample as DEGRADED, never DOWN, and reports the first issue", () => {
    const r = deriveHealth({ ...ok, sample: { ok: false, issues: ["文件返回 HTTP 403", "x"], status: 403, ms: 9 } }, 4);
    expect(r).toEqual({ health: "DEGRADED", failures: 5, message: "文件返回 HTTP 403" });
  });

  it("recovers: a good check after failures resets the counter", () => {
    expect(deriveHealth(ok, 7).failures).toBe(0);
  });
});

describe("ranking by health", () => {
  type Row = ResolvedSource & { sourcePriority: number; filePriority: number };
  const row = (id: string, over: Partial<Row> = {}): Row => ({
    fileId: id,
    sourceId: `s-${id}`,
    kind: "global",
    label: id,
    provider: "demo",
    resolutionHeight: 1080,
    resolutionLabel: "1080p",
    container: "mp4",
    support: "native",
    playable: true,
    reason: null,
    reasonMessage: null,
    preferred: false,
    health: "HEALTHY",
    healthCheckedAt: null,
    sourcePriority: 0,
    filePriority: 0,
    ...over,
  });
  const order = (rows: Row[]) => rankSources(rows).map((r) => r.fileId);

  it("demotes a DOWN source below a working one, even an own or preferred one", () => {
    expect(order([row("downOwn", { kind: "own", health: "DOWN" }), row("globalOk")])).toEqual(["globalOk", "downOwn"]);
    expect(order([row("downPreferred", { preferred: true, health: "DOWN" }), row("ok")])).toEqual([
      "ok",
      "downPreferred",
    ]);
  });

  it("keeps DEGRADED and UNKNOWN sources in their normal place", () => {
    expect(order([row("degradedOwn", { kind: "own", health: "DEGRADED" }), row("globalOk")])).toEqual([
      "degradedOwn",
      "globalOk",
    ]);
    expect(order([row("unknownOwn", { kind: "own", health: "UNKNOWN" }), row("globalOk")])[0]).toBe("unknownOwn");
  });

  it("still ranks a DOWN source above an unplayable one", () => {
    expect(
      order([row("broken", { playable: false, reason: "FILE_MISSING" }), row("down", { health: "DOWN" })]),
    ).toEqual(["down", "broken"]);
  });
});
