import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "production" ? "info" : "debug"),
  redact: [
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
  ],
});
