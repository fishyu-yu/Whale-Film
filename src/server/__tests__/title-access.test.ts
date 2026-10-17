import { describe, expect, it } from "vitest";
import { buildTitleWhere } from "../catalog-filters";
import { canSeeTitle, matchableTitleWhere, ownPrivateTitleWhere, visibleTitleWhere } from "../title-access";

describe("visibleTitleWhere", () => {
  it("is the plain published filter without a viewer", () => {
    expect(visibleTitleWhere()).toEqual({ status: "PUBLISHED" });
    expect(visibleTitleWhere(null)).toEqual({ status: "PUBLISHED" });
  });

  it("adds only the viewer's own private titles that still have one of their files", () => {
    expect(visibleTitleWhere("u1")).toEqual({ OR: [{ status: "PUBLISHED" }, ownPrivateTitleWhere("u1")] });
    expect(ownPrivateTitleWhere("u1")).toEqual({
      status: "PRIVATE",
      ownerUserId: "u1",
      files: { some: { source: { scope: "PRIVATE", ownerUserId: "u1" } } },
    });
  });

  it("never mentions another user in the viewer's filter", () => {
    expect(JSON.stringify(visibleTitleWhere("u1"))).not.toContain("u2");
  });
});

describe("matchableTitleWhere", () => {
  it("offers published titles and the user's own private titles", () => {
    expect(matchableTitleWhere("u1")).toEqual({
      OR: [{ status: "PUBLISHED" }, { status: "PRIVATE", ownerUserId: "u1" }],
    });
  });
});

describe("canSeeTitle", () => {
  it("shows published titles to everybody and private ones to their owner only", () => {
    expect(canSeeTitle({ status: "PUBLISHED", ownerUserId: null }, null)).toBe(true);
    expect(canSeeTitle({ status: "PRIVATE", ownerUserId: "u1" }, "u1")).toBe(true);
    expect(canSeeTitle({ status: "PRIVATE", ownerUserId: "u1" }, "u2")).toBe(false);
    expect(canSeeTitle({ status: "PRIVATE", ownerUserId: "u1" }, null)).toBe(false);
    expect(canSeeTitle({ status: "DRAFT", ownerUserId: null }, "u1")).toBe(false);
  });
});

describe("buildTitleWhere with a viewer", () => {
  it("starts from the visibility filter", () => {
    const and = (buildTitleWhere({ q: "x" }, "u1") as { AND: unknown[] }).AND;
    expect(and[0]).toEqual(visibleTitleWhere("u1"));
    expect((buildTitleWhere({}) as { AND: unknown[] }).AND[0]).toEqual({ status: "PUBLISHED" });
  });
});
