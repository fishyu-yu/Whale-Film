import { describe, expect, it } from "vitest";
import {
  canCreateScope,
  canManageSource,
  canSeeDiagnostics,
  canUseSource,
  playableSourceWhere,
  visibleSourceWhere,
} from "../access";

const admin = { id: "admin", role: "admin" };
const alice = { id: "alice", role: "user" };
const bob = { id: "bob", role: null };

const privateOfAlice = { scope: "PRIVATE", ownerUserId: "alice" } as const;
const global = { scope: "GLOBAL", ownerUserId: null, sharedPlayback: true } as const;
const globalNotShared = { scope: "GLOBAL", ownerUserId: null, sharedPlayback: false } as const;

describe("source access rules", () => {
  it("lets only the owner use a PRIVATE source, administrators included", () => {
    expect(canUseSource(privateOfAlice, "alice")).toBe(true);
    expect(canUseSource(privateOfAlice, "bob")).toBe(false);
    expect(canUseSource(privateOfAlice, "admin")).toBe(false);
    expect(canUseSource(privateOfAlice, null)).toBe(false);
  });

  it("lets everybody use a GLOBAL source only when shared playback is cleared", () => {
    expect(canUseSource(global, "bob")).toBe(true);
    expect(canUseSource(global, null)).toBe(true);
    expect(canUseSource(globalNotShared, "bob")).toBe(false);
  });

  it("gives administrators no management access to PRIVATE sources", () => {
    expect(canManageSource(privateOfAlice, alice)).toBe(true);
    expect(canManageSource(privateOfAlice, bob)).toBe(false);
    expect(canManageSource(privateOfAlice, admin)).toBe(false);
    expect(canManageSource(global, admin)).toBe(true);
    expect(canManageSource(global, alice)).toBe(false);
  });

  it("allows diagnostics for administrators on any source", () => {
    expect(canSeeDiagnostics(privateOfAlice, admin)).toBe(true);
    expect(canSeeDiagnostics(privateOfAlice, bob)).toBe(false);
  });

  it("allows only administrators to create GLOBAL connections", () => {
    expect(canCreateScope("GLOBAL", admin)).toBe(true);
    expect(canCreateScope("GLOBAL", alice)).toBe(false);
    expect(canCreateScope("PRIVATE", alice)).toBe(true);
  });

  it("builds query filters that name the viewer, never everybody's PRIVATE sources", () => {
    expect(visibleSourceWhere("alice")).toEqual({
      OR: [
        { scope: "GLOBAL", sharedPlayback: true },
        { scope: "PRIVATE", ownerUserId: "alice" },
      ],
    });
    // Anonymous visitors only get shared GLOBAL sources.
    expect(visibleSourceWhere(null)).toEqual({ OR: [{ scope: "GLOBAL", sharedPlayback: true }] });
    expect(JSON.stringify(playableSourceWhere("alice"))).toContain('"enabled":true');
  });
});
