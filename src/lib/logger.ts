import pino from "pino";

/** Fields that can carry credentials; their values are never written to logs. */
export const REDACT_PATHS = [
  "*.secrets",
  "*.secretAccessKey",
  "*.password",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "*.mockToken",
  "*.cookie",
  "*.providerState",
  "secrets",
  "providerState",
];

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "production" ? "info" : "debug"),
  redact: REDACT_PATHS,
});
