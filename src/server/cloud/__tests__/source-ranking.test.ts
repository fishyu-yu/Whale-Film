import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, heightOf } from "../../sync-core";
import { rankSources, resolutionLabel, type ResolvedSource } from "../source-resolver";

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
  health: "UNKNOWN",
  healthCheckedAt: null,
  sourcePriority: 0,
  filePriority: 0,
  ...over,
});
const order = (rows: Row[]) => rankSources(rows).map((r) => r.fileId);

describe("rankSources", () => {
  it("prefers the own source over a better global one", () => {
    expect(
      order([row("global4k", { resolutionHeight: 2160 }), row("own1080", { kind: "own", resolutionHeight: 1080 })]),
    ).toEqual(["own1080", "global4k"]);
  });

  it("puts unplayable sources last, whatever their quality", () => {
    expect(
      order([
        row("broken4k", { playable: false, reason: "FILE_MISSING", resolutionHeight: 2160, kind: "own" }),
        row("ok720", { resolutionHeight: 720 }),
      ]),
    ).toEqual(["ok720", "broken4k"]);
  });

  it("lets a remembered choice beat the own/global default", () => {
    expect(order([row("own", { kind: "own" }), row("pickedGlobal", { preferred: true })])).toEqual([
      "pickedGlobal",
      "own",
    ]);
  });

  it("ranks by browser support, then resolution, then priorities", () => {
    expect(
      order([
        row("mkv4k", { support: "maybe", resolutionHeight: 2160 }),
        row("mp4720", { resolutionHeight: 720 }),
        row("mp41080", { resolutionHeight: 1080 }),
      ]),
    ).toEqual(["mp41080", "mp4720", "mkv4k"]);
    expect(order([row("b", { sourcePriority: 2 }), row("a", { sourcePriority: 1 })])).toEqual(["a", "b"]);
    expect(order([row("b", { filePriority: 2 }), row("a", { filePriority: 1 })])).toEqual(["a", "b"]);
  });

  it("labels resolutions", () => {
    expect(resolutionLabel(2160)).toBe("4K");
    expect(resolutionLabel(1080)).toBe("1080p");
    expect(resolutionLabel(null)).toBeNull();
  });
});

describe("sync helpers", () => {
  it("reads the height from a detected resolution", () => {
    expect(heightOf("1080p")).toBe(1080);
    expect(heightOf("2160p")).toBe(2160);
    expect(heightOf(undefined)).toBeNull();
    expect(heightOf("4k")).toBeNull();
  });

  it("round-trips the folder cursor", () => {
    expect(decodeCursor(encodeCursor(2, "500"))).toEqual({ rootIndex: 2, cursor: "500" });
    expect(decodeCursor("500")).toEqual({ rootIndex: 0, cursor: undefined });
    expect(decodeCursor(null)).toEqual({ rootIndex: 0, cursor: undefined });
    expect(decodeCursor(encodeCursor(1, "a|b"))).toEqual({ rootIndex: 1, cursor: "a|b" });
  });
});
