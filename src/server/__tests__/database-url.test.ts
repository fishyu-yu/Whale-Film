import { describe, expect, it } from "vitest";
import { databaseUrl } from "../database-url";

const pieces = { DATABASE_HOST: "db", DATABASE_USER: "cineflow", DATABASE_NAME: "cineflow" };

describe("databaseUrl", () => {
  it("prefers DATABASE_URL and ignores an empty one", () => {
    expect(databaseUrl({ ...pieces, DATABASE_URL: "postgresql://a:b@h:1/d" })).toBe("postgresql://a:b@h:1/d");
    expect(databaseUrl({ ...pieces, DATABASE_URL: "", DATABASE_PASSWORD: "pw" })).toBe(
      "postgresql://cineflow:pw@db:5432/cineflow",
    );
    expect(databaseUrl({})).toBeUndefined();
  });

  // pg (pg-connection-string) parses with WHATWG URL and decodeURIComponent.
  it.each(["abc/def", "a@b:c", "100%", "x?y#z", "sp ace", "+/=base64==", "密码"])(
    "round-trips the password %j through URL parsing",
    (password) => {
      const url = new URL(databaseUrl({ ...pieces, DATABASE_PASSWORD: password })!);
      expect(url.hostname).toBe("db");
      expect(url.port).toBe("5432");
      expect(url.pathname).toBe("/cineflow");
      expect(decodeURIComponent(url.username)).toBe("cineflow");
      expect(decodeURIComponent(url.password)).toBe(password);
    },
  );
});
