#!/usr/bin/env node
// Lists page/component files that still import Element Plus directly.
//
// During the UI migration only `src/ui/primitives` may import `element-plus`.
// This guard is informational while pages migrate: it always exits 0, so it
// can run in CI without blocking the P0/P1 work.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const targets = ["src/pages", "src/components"];
const importPattern = /\bfrom\s+['"]element-plus['"]/;
const scriptPattern = /<script\b[^>]*>([\s\S]*?)<\/script>/g;

function collectFiles(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else if (entry.isFile() && /\.(vue|ts|tsx|js|jsx)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

const offenders = [];
for (const target of targets) {
  for (const file of collectFiles(join(root, target))) {
    const source = readFileSync(file, "utf8");
    const scriptSources =
      file.endsWith(".vue") ? [...source.matchAll(scriptPattern)].map((match) => match[1]) : [source];
    if (scriptSources.some((script) => importPattern.test(script))) {
      offenders.push(relative(root, file));
    }
  }
}

offenders.sort();
for (const file of offenders) {
  console.log(file);
}
process.exitCode = 0;
