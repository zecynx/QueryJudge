import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// drizzle-kit qualifies foreign-key targets with the default `"public"`
// schema even when the tables are declared without a schema. The PG test
// suite migrates into a random schema via search_path, so those qualifiers
// must be stripped from every generated migration.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = join(repo, "packages/core/drizzle-pg");

if (!existsSync(migrationsDir)) {
  console.log(`no pg migrations at ${migrationsDir}`);
  process.exit(0);
}

let changed = 0;
for (const file of readdirSync(migrationsDir)) {
  if (!file.endsWith(".sql")) continue;
  const path = join(migrationsDir, file);
  const before = readFileSync(path, "utf8");
  const after = before.replaceAll('"public".', "");
  if (after !== before) {
    writeFileSync(path, after);
    changed += 1;
  }
}

console.log(`normalized ${changed} pg migration file(s)`);
