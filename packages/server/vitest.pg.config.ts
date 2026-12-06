import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

const CORE_PG = resolve(import.meta.dirname, "../../.build/core-pg/src");

export default defineConfig({
  plugins: [{
    name: "core-pg-alias",
    enforce: "pre",
    resolveId(source) {
      if (source === "@queryjudge/core") return `${CORE_PG}/index.ts`;
      if (source.startsWith("@queryjudge/core/")) {
        return `${CORE_PG}/${source.slice("@queryjudge/core/".length)}.ts`;
      }
      return null;
    },
  }],
  test: {
    include: ["test/pg/**/*.test.ts"],
    environment: "node",
    pool: "forks",
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
