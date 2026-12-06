import { cpSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(repo, ".build/core-pg");
const assembleOnly = process.argv.includes("--assemble-only");

rmSync(out, { recursive: true, force: true });
cpSync(join(repo, "packages/core/src"), join(out, "src"), { recursive: true });
cpSync(join(repo, "packages/core/dialect/pg/db"), join(out, "src/db"), { recursive: true });

if (!assembleOnly) {
  throw new Error("build steps land in Task 4");
}
console.log(`assembled ${out}`);
