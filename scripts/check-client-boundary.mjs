#!/usr/bin/env node
// Client package boundary gate. The published clients (@queryjudge/api-client,
// @queryjudge/cli, @queryjudge/mcp) are standalone npm packages: they may talk
// to the REST API over HTTP but must never import server-side workspace code or
// Cloudflare bindings.
//
// Scans packages/{api-client,cli,mcp}/src/**/*.ts for module specifiers that
// point at:
//   - @queryjudge/core, @queryjudge/server, @queryjudge/worker, @queryjudge/web
//   - @cloudflare/*
// and packages/{api-client,cli,mcp}/package.json for the same @queryjudge
// workspace packages in dependencies/devDependencies/peerDependencies.
// @queryjudge/api-client is allowed: the CLI and MCP packages build on it.
//
// Violations print as `file:line: rule` and fail the check with exit 1.
//
// Optional first argument overrides the repository root (used for manual
// checks against a fixture directory).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = process.argv[2]
  ? resolve(process.argv[2])
  : join(dirname(fileURLToPath(import.meta.url)), "..");

const CLIENT_PACKAGES = ["api-client", "cli", "mcp"];

const BANNED_PREFIXES = [
  "@queryjudge/core",
  "@queryjudge/server",
  "@queryjudge/worker",
  "@queryjudge/web",
];

const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies"];

/**
 * Returns the banned rule a module specifier violates, or null. A bare package
 * name and its subpaths are both rejected; `@queryjudge/api-client` and
 * unrelated packages pass.
 */
function bannedImportRule(specifier) {
  if (specifier.startsWith("@cloudflare/")) return "@cloudflare/*";
  for (const prefix of BANNED_PREFIXES) {
    if (specifier === prefix || specifier.startsWith(`${prefix}/`)) {
      return prefix;
    }
  }
  return null;
}

/** Recursively collects every .ts file under dir. */
function collectTypeScriptFiles(dir) {
  const files = [];
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTypeScriptFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(fullPath);
    }
  }
  return files;
}

function toPosixPath(file) {
  return relative(repoRoot, file).split(sep).join("/");
}

// Matches the specifier of static imports/exports (`... from "x"`), bare
// side-effect imports (`import "x"`), dynamic import() and require() calls.
// It errs toward over-matching on purpose: a string in a comment can only make
// the gate stricter, never looser.
const MODULE_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)["']([^"']+)["']/g;

const violations = [];

for (const packageName of CLIENT_PACKAGES) {
  const packageRoot = join(repoRoot, "packages", packageName);
  const srcRoot = join(packageRoot, "src");

  for (const file of collectTypeScriptFiles(srcRoot)) {
    const relPath = toPosixPath(file);
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      // `matchAll` needs the global regex lastIndex reset per line.
      MODULE_SPECIFIER.lastIndex = 0;
      for (const match of line.matchAll(MODULE_SPECIFIER)) {
        const rule = bannedImportRule(match[1]);
        if (rule) {
          violations.push(`${relPath}:${index + 1}: ${rule}`);
        }
      }
    });
  }

  const manifestPath = join(packageRoot, "package.json");
  if (!existsSync(manifestPath)) continue;
  const manifestText = readFileSync(manifestPath, "utf8");
  const manifestLines = manifestText.split("\n");
  const manifest = JSON.parse(manifestText);
  for (const field of DEP_FIELDS) {
    for (const dependency of Object.keys(manifest[field] ?? {})) {
      if (bannedImportRule(dependency) === null) continue;
      const lineIndex = manifestLines.findIndex((line) =>
        line.includes(`"${dependency}"`),
      );
      const lineNumber = lineIndex === -1 ? 1 : lineIndex + 1;
      violations.push(`${toPosixPath(manifestPath)}:${lineNumber}: ${dependency}`);
    }
  }
}

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}

console.log("client boundary check passed");
