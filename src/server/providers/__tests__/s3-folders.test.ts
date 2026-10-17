import { ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import { createS3MediaProvider, s3Provider } from "../s3";

type Page = { CommonPrefixes?: { Prefix: string }[]; IsTruncated?: boolean; NextContinuationToken?: string };

/** S3Client stand-in answering Delimiter listings from a flat key list. */
function fakeClient(keys: string[], pageLimit = 1000) {
  const calls: { Prefix?: string; Delimiter?: string; ContinuationToken?: string; MaxKeys?: number }[] = [];
  const client = {
    send: async (cmd: unknown) => {
      if (!(cmd instanceof ListObjectsV2Command)) throw new Error("unexpected command");
      const input = cmd.input;
      calls.push({
        Prefix: input.Prefix,
        Delimiter: input.Delimiter,
        ContinuationToken: input.ContinuationToken,
        MaxKeys: input.MaxKeys,
      });
      const prefix = input.Prefix ?? "";
      const all = [
        ...new Set(
          keys
            .filter((k) => k.startsWith(prefix))
            .map((k) => k.slice(prefix.length))
            .filter((rest) => rest.includes("/"))
            .map((rest) => `${prefix}${rest.split("/")[0]}/`),
        ),
      ].sort();
      const start = Number(input.ContinuationToken ?? 0);
      const slice = all.slice(start, start + pageLimit);
      const end = start + pageLimit;
      const page: Page = {
        CommonPrefixes: slice.map((Prefix) => ({ Prefix })),
        IsTruncated: end < all.length,
        NextContinuationToken: end < all.length ? String(end) : undefined,
      };
      return page;
    },
    destroy: () => {},
  } as unknown as S3Client;
  return { client, calls };
}

const make = (keys: string[], rootPath = "", pageLimit?: number) => {
  const { client, calls } = fakeClient(keys, pageLimit);
  const provider = createS3MediaProvider(
    {
      config: { bucket: "media", region: "auto" },
      secrets: { accessKeyId: "a", secretAccessKey: "s" },
      rootPath,
    },
    client,
  );
  return { provider, calls };
};

describe("S3 listFolders", () => {
  it("advertises the folder picker capability", () => {
    expect(s3Provider.capabilities.folders).toBe(true);
  });

  it("lists the common prefixes below the root, sorted, with nested-folder hints", async () => {
    const { provider } = make(["Movies/a.mp4", "Movies/Old/b.mp4", "TV/Show/S01/e1.mp4", "TV/readme.txt", "root.mp4"]);
    const folders = await provider.listFolders!();
    expect(folders).toEqual([
      { id: "Movies", name: "Movies", path: "Movies", hasChildren: true },
      { id: "TV", name: "TV", path: "TV", hasChildren: true },
    ]);
  });

  it("marks folders without sub-folders", async () => {
    const { provider } = make(["Movies/a.mp4", "Movies/b.mp4"]);
    expect(await provider.listFolders!()).toEqual([
      { id: "Movies", name: "Movies", path: "Movies", hasChildren: false },
    ]);
  });

  it("browses a parent path and returns paths relative to the source root", async () => {
    const { provider, calls } = make(["lib/TV/Show/S01/e1.mp4", "lib/TV/Show/S02/e1.mp4", "lib/TV/Other/x.mp4"], "lib");
    const folders = await provider.listFolders!({ parentPath: "TV" });
    expect(folders.map((f) => f.path)).toEqual(["TV/Other", "TV/Show"]);
    expect(folders.map((f) => f.id)).toEqual(["lib/TV/Other", "lib/TV/Show"]);
    expect(calls[0]).toMatchObject({ Prefix: "lib/TV/", Delimiter: "/" });
  });

  it("follows continuation tokens", async () => {
    const keys = Array.from({ length: 5 }, (_, i) => `d${i}/f.mp4`);
    const { provider, calls } = make(keys, "", 2);
    const folders = await provider.listFolders!();
    expect(folders.map((f) => f.name)).toEqual(["d0", "d1", "d2", "d3", "d4"]);
    expect(calls.filter((c) => c.ContinuationToken !== undefined).length).toBeGreaterThan(0);
  });

  it("returns paths that can be browsed again and synced (addSyncRoot looks a folder up under its parent)", async () => {
    const { provider } = make(["lib/Movies/2024/a.mp4"], "lib");
    const [top] = await provider.listFolders!();
    expect(top.path).toBe("Movies");
    const [child] = await provider.listFolders!({ parentPath: top.path });
    expect(child.path).toBe("Movies/2024");
  });
});
