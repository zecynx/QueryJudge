import { execSync } from "node:child_process";
import { cpSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(repo, ".build/core-pg");
const assembleOnly = process.argv.includes("--assemble-only");

rmSync(out, { recursive: true, force: true });
cpSync(join(repo, "packages/core/src"), join(out, "src"), { recursive: true });
cpSync(join(repo, "packages/core/dialect/pg/db"), join(out, "src/db"), { recursive: true });

// The assembled tree lives outside packages/core, so TypeScript's node_modules
// walk from .build/core-pg/src cannot see drizzle-orm/hono/zod. Point it at the
// core package's dependencies for the pg typecheck.
symlinkSync(join(repo, "packages/core/node_modules"), join(out, "node_modules"), "dir");

if (!assembleOnly) {
  execSync("pnpm --filter @queryjudge/core exec tsc -p tsconfig.pg.json", {
    stdio: "inherit",
    cwd: repo,
  });
  execSync("pnpm --filter @queryjudge/server exec tsc -p tsconfig.pg.json", {
    stdio: "inherit",
    cwd: repo,
  });
}
console.log(`assembled ${out}`);
