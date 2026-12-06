import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// drizzle-kit qualifies foreign-key targets with the default `"public"`
// schema even when the tables are declared without a schema. The PG test
// suite migrates into a random schema via search_path, so those qualifiers
// must be stripped from every generated migration. drizzle-kit also omits the
// final newline, so every generated file is normalized to end with exactly
// one.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = join(repo, "packages/core/drizzle-pg");

if (!existsSync(migrationsDir)) {
  console.log(`no pg migrations at ${migrationsDir}`);
  process.exit(0);
}

/** Strips trailing whitespace and appends exactly one newline. */
function withSingleTrailingNewline(text) {
  return `${text.replace(/\s+$/, "")}\n`;
}

/** Rewrites `path` when `transform` + newline normalization changes it.
 *  Returns true when the file was written. */
function normalize(path, transform) {
  const before = readFileSync(path, "utf8");
  const after = withSingleTrailingNewline(transform(before));
  if (after === before) return false;
  writeFileSync(path, after);
  return true;
}

let changed = 0;
for (const file of readdirSync(migrationsDir)) {
  if (!file.endsWith(".sql")) continue;
  if (
    normalize(join(migrationsDir, file), (text) =>
      text.replaceAll('"public".', ""),
    )
  ) {
    changed += 1;
  }
}

// drizzle-kit owns meta/_journal.json; only its missing trailing newline is
// normalized here so the committed metadata stays byte-clean.
const journal = join(migrationsDir, "meta", "_journal.json");
if (existsSync(journal) && normalize(journal, (text) => text)) {
  changed += 1;
}

console.log(`normalized ${changed} pg migration file(s)`);
