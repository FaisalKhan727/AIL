import { defineConfig } from "vitest/config";
import path from "node:path";

// Route-level tests against a real Postgres: a fresh schema is created and
// migrated for each run (tests/integration/global-setup.ts) and dropped after.
//   DATABASE_URL_TEST=postgresql://… npx vitest run -c vitest.integration.config.ts
// Falls back to DATABASE_URL (still in its own throwaway schema).
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    globalSetup: ["tests/integration/global-setup.ts"],
    setupFiles: ["tests/integration/setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
