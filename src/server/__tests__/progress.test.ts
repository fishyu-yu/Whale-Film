import { describe, expect, it } from "vitest";
import { isCompleted, resumePosition } from "../progress";
import { formatBytes, formatDuration } from "../../lib/format";

describe("progress rules", () => {
  it("completes at 95%", () => {
    expect(isCompleted(94, 100)).toBe(false);
    expect(isCompleted(95, 100)).toBe(true);
    expect(isCompleted(10, null)).toBe(false);
  });

  it("does not mark short videos complete at the start", () => {
    expect(isCompleted(1, 90)).toBe(false);
  });

  it("resumes unfinished items only", () => {
    expect(resumePosition(300, 600, false)).toBe(300);
    expect(resumePosition(300, 600, true)).toBe(0);
    expect(resumePosition(3, 600, false)).toBe(0);
    expect(resumePosition(598, 600, false)).toBe(0);
  });
});

describe("formatters", () => {
  it("formats durations", () => {
    expect(formatDuration(125)).toBe("2:05");
    expect(formatDuration(3725)).toBe("1:02:05");
  });
  it("formats bytes", () => {
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(null)).toBe("—");
  });
});
