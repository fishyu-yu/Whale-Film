import { describe, expect, it } from "vitest";
import { s3Provider } from "../s3";

const base = { bucket: "media", region: "auto" };
const parse = (forcePathStyle: unknown) => s3Provider.configSchema.safeParse({ ...base, forcePathStyle });

describe("S3 config: forcePathStyle", () => {
  it("parses the admin form strings explicitly", () => {
    expect(parse("true")).toMatchObject({ success: true, data: { forcePathStyle: true } });
    expect(parse("false")).toMatchObject({ success: true, data: { forcePathStyle: false } });
  });

  it("accepts stored booleans and an omitted value", () => {
    expect(parse(true)).toMatchObject({ success: true, data: { forcePathStyle: true } });
    expect(parse(false)).toMatchObject({ success: true, data: { forcePathStyle: false } });
    const omitted = s3Provider.configSchema.safeParse(base);
    expect(omitted.success && omitted.data.forcePathStyle).toBeUndefined();
  });

  it("rejects anything else instead of guessing", () => {
    for (const bad of ["yes", "0", "1", "", "False", 1]) expect(parse(bad).success).toBe(false);
  });
});
