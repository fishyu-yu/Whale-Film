import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; slug: string; name: string; year: number | null; sortOrder: number };
const rows: Row[] = [];

// In-memory stand-in for db.title.findMany: honours `id in`, `take` and
// returns rows in insertion order, like a query without ORDER BY may.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    title: {
      findMany: async (args: { where?: { AND?: { id?: { in: string[] } }[] }; take?: number }) => {
        const ids = args.where?.AND?.find((w) => w.id)?.id?.in;
        const hits = ids ? rows.filter((r) => ids.includes(r.id)) : rows;
        return hits.slice(0, args.take ?? hits.length).map((r) => ({ ...r }));
      },
    },
  },
}));

const { listTitles } = await import("../catalog");

describe("listTitles", () => {
  beforeEach(() => {
    rows.length = 0;
    for (let i = 0; i < 500; i++) rows.push({ id: `t${i}`, slug: `t${i}`, name: `T${i}`, year: 2020, sortOrder: i });
    rows.push({ id: "late", slug: "late", name: "Late", year: 2100, sortOrder: 9999 });
  });

  it("sorts every match before applying the 500-row limit", async () => {
    const newest = await listTitles({ sort: "newest" });
    expect(newest).toHaveLength(500);
    expect(newest[0].id).toBe("late");

    const curated = await listTitles({ sort: "curated" });
    expect(curated.map((t) => t.id)).not.toContain("late");
    expect(curated[0].id).toBe("t0");
  });

  it("keeps the sorted order when fetching the cards", async () => {
    rows.length = 0;
    rows.push(
      { id: "a", slug: "a", name: "A", year: 1990, sortOrder: 2 },
      { id: "b", slug: "b", name: "B", year: null, sortOrder: 1 },
      { id: "c", slug: "c", name: "C", year: 2010, sortOrder: 0 },
    );
    expect((await listTitles({ sort: "oldest" })).map((t) => t.id)).toEqual(["b", "a", "c"]);
    expect((await listTitles({ sort: "newest" })).map((t) => t.id)).toEqual(["c", "a", "b"]);
    expect((await listTitles()).map((t) => t.id)).toEqual(["c", "b", "a"]);
  });
});
