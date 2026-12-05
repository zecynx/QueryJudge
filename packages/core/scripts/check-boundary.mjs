#!/usr/bin/env node
// Platform boundary gate for the core package. Scans src/**/*.ts for platform
// leaks:
//   - `@cloudflare/` imports and `c.env.` property access are forbidden: core
//     must stay platform-neutral and never touch Worker bindings.
//   - `db.batch(` is forbidden: atomic multi-statement writes go through the
//     Database port's `unitOfWork`.
//   - `.run(sql` is forbidden: raw SQL goes through `runSql`/`allSql`.
//   - `unixepoch()` is only allowed in the SQLite dialect boundary and the two
//     known pre-existing embedded-SQL sites; new uses belong to a dialect
//     helper.
//   - `drizzle-orm/d1` is forbidden: core must not depend on the D1 driver.
// Violations print as `file:line: rule` and fail the check. An optional first
// argument overrides the package root (used by check-boundary.test.mjs).

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const coreRoot = process.argv[2]
  ? resolve(process.argv[2])
  : join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(coreRoot, "src");

// `unixepoch()` is deferred to the future Postgres dialect project; only these
// modules may use it today.
const UNIXEPOCH_EXEMPT = new Set([
  "src/db/dialect.ts",
  "src/judging/reuse.ts",
  "src/routes/invalidations.ts",
]);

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
  return relative(coreRoot, file).split(sep).join("/");
}

const violations = [];

for (const file of collectFiles(srcRoot)) {
  const relPath = toPosixPath(file);
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (line.includes("@cloudflare/")) {
      violations.push(`${relPath}:${lineNumber}: @cloudflare/`);
    }
    if (line.includes("c.env.")) {
      violations.push(`${relPath}:${lineNumber}: c.env.`);
    }
    if (line.includes("db.batch(")) {
      violations.push(`${relPath}:${lineNumber}: db.batch(`);
    }
    if (line.includes(".run(sql")) {
      violations.push(`${relPath}:${lineNumber}: .run(sql`);
    }
    if (!UNIXEPOCH_EXEMPT.has(relPath) && line.includes("unixepoch()")) {
      violations.push(`${relPath}:${lineNumber}: unixepoch()`);
    }
    if (line.includes("drizzle-orm/d1")) {
      violations.push(`${relPath}:${lineNumber}: drizzle-orm/d1`);
    }
  });
}

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}

console.log("boundary check passed");
