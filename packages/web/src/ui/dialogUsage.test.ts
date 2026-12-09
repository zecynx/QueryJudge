import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const APP_DIALOG = "src/ui/primitives/AppDialog.vue";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = resolve(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".vue") ? [full] : [];
  });
}

describe("dialog usage", () => {
  it("uses AppDialog everywhere outside the primitive", () => {
    const offenders = walk(resolve(process.cwd(), "src")).filter((file) => {
      const path = relative(process.cwd(), file).split(sep).join("/");
      return path !== APP_DIALOG && readFileSync(file, "utf8").includes("<el-dialog");
    });
    expect(offenders).toEqual([]);
  });
});
