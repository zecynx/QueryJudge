import { execSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(repo, ".build/core-pg");
const coreSrc = join(out, "src");
const serverDir = join(repo, "packages/server");
const serverPgBundle = join(serverDir, "dist/server-pg.mjs");
const assembleOnly = process.argv.includes("--assemble-only");

rmSync(out, { recursive: true, force: true });
cpSync(join(repo, "packages/core/src"), coreSrc, { recursive: true });
cpSync(join(repo, "packages/core/dialect/pg/db"), join(coreSrc, "db"), { recursive: true });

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

  // esbuild's CLI aliases cannot rewrite the core subpath imports, so drive the
  // JS API and resolve every @queryjudge/core* specifier into the assembled
  // tree. Load esbuild through the server package, where it is a devDependency.
  const require = createRequire(join(serverDir, "package.json"));
  const { build: esbuild } = require("esbuild");

  mkdirSync(dirname(serverPgBundle), { recursive: true });
  await esbuild({
    entryPoints: [join(serverDir, "src/index-pg.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: serverPgBundle,
    external: ["pg", "better-sqlite3"],
    logLevel: "info",
    plugins: [
      {
        name: "core-pg-alias",
        setup(api) {
          api.onResolve({ filter: /^@queryjudge\/core$/ }, () => ({
            path: join(coreSrc, "index.ts"),
          }));
          api.onResolve({ filter: /^@queryjudge\/core\// }, (args) => ({
            path: join(coreSrc, `${args.path.slice("@queryjudge/core/".length)}.ts`),
          }));
        },
      },
    ],
  });
  console.log(`built ${serverPgBundle}`);
}

console.log(`assembled ${out}`);
