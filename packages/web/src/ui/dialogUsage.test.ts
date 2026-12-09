import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = resolve(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".vue") ? [full] : [];
  });
}

describe("dialog usage", () => {
  it("uses AppDialog everywhere outside the primitive", () => {
    const files = [
      ...walk(resolve(process.cwd(), "src/pages")),
      ...walk(resolve(process.cwd(), "src/components")),
    ];
    const offenders = files.filter((file) => {
      const source = readFileSync(file, "utf8");
      return source.includes("<el-dialog") && !file.endsWith("AppDialog.vue");
    });
    expect(offenders).toEqual([]);
  });
});
