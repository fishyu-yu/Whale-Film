import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { REDACT_PATHS } from "../logger";

describe("logger redaction", () => {
  it("never writes credentials", () => {
    let out = "";
    const sink = new Writable({
      write(chunk, _enc, cb) {
        out += chunk.toString();
        cb();
      },
    });
    const log = pino({ redact: REDACT_PATHS }, sink);
    log.info({ source: { secrets: "ENC-BLOB", mockToken: "tok-123", accessToken: "at-1", refreshToken: "rt-1" } }, "x");
    log.info({ secrets: "ENC-BLOB-2", providerState: "STATE-1" }, "y");
    log.info({ headers: { cookie: "sid=abc" } }, "z");
    for (const secret of ["ENC-BLOB", "tok-123", "at-1", "rt-1", "ENC-BLOB-2", "STATE-1", "sid=abc"]) {
      expect(out).not.toContain(secret);
    }
  });
});
