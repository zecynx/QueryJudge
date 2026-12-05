import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  cloudflareTest,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  // Read drizzle-kit generated migrations so tests can apply them to D1.
  const migrations = await readD1Migrations(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "../core/drizzle"),
  );

  return {
    // Miniflare + real argon2 + multi-pass demo seeding can exceed Vitest's
    // 5s default on CI runners. Match the core suite's budget.
    test: {
      testTimeout: 20_000,
      hookTimeout: 30_000,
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
