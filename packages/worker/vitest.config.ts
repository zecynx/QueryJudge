import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig(async () => {
  // Read drizzle-kit generated migrations so tests can apply them to D1.
  const migrations = await readD1Migrations(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../core/drizzle"),
  );

  return {
    // scripts/*.test.mjs runs under Node's built-in test runner
    // (`node --test`), not in the Workers pool.
    test: {
      exclude: [...configDefaults.exclude, "scripts/**"],
    },
    plugins: [
      cloudflareTest({
        // wrangler.toml declares the Workers AI binding ([ai]) for deployed
        // environments; tests must never open a remote proxy session to
        // Cloudflare (it would require CLOUDFLARE_API_TOKEN), so remote
        // bindings are disabled here. Tests that exercise provider
        // 'workers_ai' stub env.AI with a fake (see llm-configs.test.ts).
        remoteBindings: false,
        wrangler: {
          configPath: "./wrangler.toml",
        },
        miniflare: {
          // Test-only binding consumed by test/db.test.ts setup.
          bindings: { TEST_MIGRATIONS: migrations },
        },
      }),
    ],
  };
});
