import { beforeEach, describe, expect, it, vi } from "vitest";

// Records the operations each action hands to db.$transaction.
const ops: unknown[][] = [];
const op = (name: string) => vi.fn((args: unknown) => ({ name, args }));
const db = {
  mediaFile: { updateMany: op("mediaFile.updateMany") },
  // The admin guards look the row up first (private titles are not theirs to touch).
  episode: { delete: op("episode.delete"), findFirst: vi.fn(async () => ({ id: "found" })) },
  season: { delete: op("season.delete"), findFirst: vi.fn(async () => ({ id: "found" })) },
  $transaction: vi.fn(async (list: unknown[]) => {
    ops.push(list);
    return [{ count: 2 }, {}];
  }),
};
const audit = vi.fn();

vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/logger", () => ({ logger: {} }));
vi.mock("@/server/audit", () => ({ audit }));
vi.mock("@/server/session", () => ({ requireAdmin: async () => ({ id: "admin" }) }));
vi.mock("@/server/sources", () => ({}));
vi.mock("@/server/providers/registry", () => ({}));
vi.mock("@/server/sync-core", () => ({}));
vi.mock("next/headers", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));

const { deleteEpisode, deleteSeason } = await import("../actions");

describe("deleting episodes and seasons", () => {
  beforeEach(() => {
    ops.length = 0;
    audit.mockClear();
  });

  it("unmaps the episode's files in the same transaction as the delete", async () => {
    await deleteEpisode("ep1");
    expect(ops).toEqual([
      [
        {
          name: "mediaFile.updateMany",
          args: { where: { episodeId: "ep1" }, data: { titleId: null, episodeId: null, matchStatus: "NEEDS_REVIEW" } },
        },
        { name: "episode.delete", args: { where: { id: "ep1" } } },
      ],
    ]);
    expect(audit).toHaveBeenCalledWith("admin", "episode.delete", "Episode", "ep1", { unmappedFiles: 2 });
  });

  it("unmaps the files of every episode in a deleted season", async () => {
    await deleteSeason("s1");
    expect(ops).toEqual([
      [
        {
          name: "mediaFile.updateMany",
          args: {
            where: { episode: { seasonId: "s1" } },
            data: { titleId: null, episodeId: null, matchStatus: "NEEDS_REVIEW" },
          },
        },
        { name: "season.delete", args: { where: { id: "s1" } } },
      ],
    ]);
    expect(audit).toHaveBeenCalledWith("admin", "season.delete", "Season", "s1", { unmappedFiles: 2 });
  });
});
