import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    // Integration tests share one database; local `prisma dev` also allows one connection.
    fileParallelism: !process.env.INTEGRATION_DATABASE_URL,
    include: ["src/**/*.test.ts", "tests/integration/**/*.test.ts"],
    env: {
      CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      PLAYBACK_SIGNING_SECRET: "test-signing-secret",
    },
  },
});
