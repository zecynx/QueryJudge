#!/usr/bin/env node
// Platform boundary gate for the worker package. Scans src/**/*.ts (except
// src/env.ts and src/index.ts, which stay outside the boundary scope) for
// platform leaks:
//   - `@cloudflare/` imports and `c.env.` property access are only allowed in
//     src/adapters/cloudflare/** (the Cloudflare adapter layer).
//   - `db.batch(` is only allowed in src/db/client.ts (the D1 adapter).
//   - raw SQL via `db.run(sql` / `.run(sql` is only allowed in
//     src/db/dialect.ts.
//   - `unixepoch()` is only allowed in src/db/dialect.ts and the two known
//     pre-existing embedded-SQL sites (see UNIXEPOCH_DEFERRED). New uses are
//     rejected; the remaining embedded statements are deferred to the
//     Postgres dialect project (spec §7).
// P1 residual: src/db/client.ts still imports the worker `Env` type and reads
// env.DB to construct the D1-backed Drizzle handle. That dependency sits
// behind the Services port and is scheduled for the P2/P3 split; it does not
// read request bindings, so the rules above do not exempt it.
// Violations print as `file:line: rule` and fail the check. An optional first
// argument overrides the package root (used by check-boundary.test.mjs).

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const workerRoot = process.argv[2]
  ? resolve(process.argv[2])
  : join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(workerRoot, "src");

/** The plan keeps env.ts and index.ts outside the boundary scope entirely. */
const SKIP_FILES = new Set(["src/env.ts", "src/index.ts"]);
/** Cloudflare-specific imports and `c.env.` reads are adapter-only. */
const CLOUDFLARE_EXEMPT_PREFIXES = ["src/adapters/cloudflare/"];
const BATCH_EXEMPT = "src/db/client.ts";
const RAW_SQL_EXEMPT = "src/db/dialect.ts";
// Deferred pre-existing embedded SQL: rewriting these belongs to the future
// Postgres dialect project (spec §7). They are the ONLY unixepoch() sites
// allowed outside src/db/dialect.ts; any new use fails the gate.
const UNIXEPOCH_DEFERRED = new Set([
  "src/judging/reuse.ts",
  "src/routes/invalidations.ts",
]);
const UNIXEPOCH_EXEMPT = new Set([RAW_SQL_EXEMPT, ...UNIXEPOCH_DEFERRED]);

/** Recursively collects every .ts file under src/. */
function collectFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(fullPath);
    }
  }
  return files;
}

function toPosixPath(file) {
  return relative(workerRoot, file).split(sep).join("/");
}

function isCloudflareExempt(relPath) {
  return CLOUDFLARE_EXEMPT_PREFIXES.some((prefix) =>
    relPath.startsWith(prefix),
  );
}

const violations = [];

for (const file of collectFiles(srcRoot)) {
  const relPath = toPosixPath(file);
  if (SKIP_FILES.has(relPath)) continue;

  const cloudflareExempt = isCloudflareExempt(relPath);
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (!cloudflareExempt && line.includes("@cloudflare/")) {
      violations.push(`${relPath}:${lineNumber}: @cloudflare/`);
    }
    if (!cloudflareExempt && line.includes("c.env.")) {
      violations.push(`${relPath}:${lineNumber}: c.env.`);
    }
    if (relPath !== BATCH_EXEMPT && line.includes("db.batch(")) {
      violations.push(`${relPath}:${lineNumber}: db.batch(`);
    }
    if (relPath !== RAW_SQL_EXEMPT && line.includes(".run(sql")) {
      violations.push(`${relPath}:${lineNumber}: db.run(sql`);
    }
    if (!UNIXEPOCH_EXEMPT.has(relPath) && line.includes("unixepoch()")) {
      violations.push(`${relPath}:${lineNumber}: unixepoch()`);
    }
  });
}

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}

console.log("boundary check passed");
