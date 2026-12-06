import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The PG drift suite needs a live postgres (PG_TEST_URL); it runs under
    // vitest.pg.config.ts, never as part of the default SQLite suite.
    exclude: ["test/pg/**", "**/node_modules/**", "**/dist/**"],
    pool: "forks",
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
