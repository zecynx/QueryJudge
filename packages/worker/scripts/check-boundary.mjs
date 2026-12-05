#!/usr/bin/env node
// Platform boundary gate for the worker package. The runtime, routes and
// domain code must stay portable: Cloudflare bindings are read only inside
// src/adapters/cloudflare/**, src/env.ts and src/index.ts. Violations print
// as `file:line: rule` and fail the check.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const workerRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(workerRoot, "src");

const SKIP_PREFIXES = ["src/adapters/cloudflare/"];
const SKIP_FILES = new Set(["src/env.ts", "src/index.ts"]);
const BATCH_EXEMPT = "src/db/unit-of-work.ts";
const UNIXEPOCH_FILES = new Set([
  "src/db/schema.ts",
  "src/db/schema-judging.ts",
  "src/db/schema-query-sets.ts",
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
  return relative(workerRoot, file).split(sep).join("/");
}

const violations = [];

for (const file of collectFiles(srcRoot)) {
  const relPath = toPosixPath(file);
  if (SKIP_FILES.has(relPath)) continue;
  if (SKIP_PREFIXES.some((prefix) => relPath.startsWith(prefix))) continue;

  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (line.includes("@cloudflare/")) {
      violations.push(`${relPath}:${lineNumber}: @cloudflare/`);
    }
    if (line.includes("c.env.")) {
      violations.push(`${relPath}:${lineNumber}: c.env.`);
    }
    if (relPath !== BATCH_EXEMPT && line.includes("db.batch(")) {
      violations.push(`${relPath}:${lineNumber}: db.batch(`);
    }
    if (UNIXEPOCH_FILES.has(relPath) && line.includes("unixepoch()")) {
      violations.push(`${relPath}:${lineNumber}: unixepoch()`);
    }
  });
}

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}

console.log("boundary check passed");
