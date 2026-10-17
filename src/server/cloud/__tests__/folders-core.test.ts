import { describe, expect, it } from "vitest";
import { CloudError } from "../errors";
import { isExcluded, normalizeExcludes, normalizeFolderPath } from "../folders-core";

describe("normalizeFolderPath", () => {
  it("normalises slashes", () => {
    expect(normalizeFolderPath("/Movies//Sintel (2010)/")).toBe("Movies/Sintel (2010)");
    expect(normalizeFolderPath("")).toBe("");
    expect(normalizeFolderPath("./a/./b")).toBe("a/b");
  });

  it("rejects traversal, backslashes and control characters", () => {
    for (const bad of ["../x", "a/../b", "a\\b", "a\u0000b", "a\nb"]) {
      expect(() => normalizeFolderPath(bad)).toThrow(CloudError);
    }
    expect(() => normalizeFolderPath("x".repeat(1100))).toThrow(CloudError);
  });
});

describe("isExcluded", () => {
  it("matches a folder name anywhere in the path, ignoring case", () => {
    expect(isExcluded("Movies/Trash/a.mp4", ["trash"])).toBe(true);
    expect(isExcluded("Movies/Sintel/a.mp4", ["trash"])).toBe(false);
  });

  it("matches a path prefix only at folder boundaries", () => {
    expect(isExcluded("Movies/Old/a.mp4", ["movies/old"])).toBe(true);
    expect(isExcluded("Movies/Old/Deep/a.mp4", ["movies/old"])).toBe(true);
    expect(isExcluded("Movies/Older/a.mp4", ["movies/old"])).toBe(false);
  });

  it("does not treat the file name as a folder", () => {
    expect(isExcluded("Movies/trash", ["trash"])).toBe(false);
    expect(isExcluded("a.mp4", [])).toBe(false);
  });

  it("cleans exclude lists", () => {
    expect(normalizeExcludes([" Trash ", "/Old/", "trash"])).toEqual(["trash", "old"]);
    expect(() => normalizeExcludes(["../x"])).toThrow(CloudError);
  });
});
