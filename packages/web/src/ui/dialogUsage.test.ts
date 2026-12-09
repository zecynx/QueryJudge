import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const APP_DIALOG = "src/ui/primitives/AppDialog.vue";
const DIALOG_TAG = /<\s*el-?dialog\b/i;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = resolve(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".vue") ? [full] : [];
  });
}

export function dialogOffenders(
  entries: Array<{ path: string; source: string }>,
): string[] {
  return entries
    .filter(({ path, source }) => path !== APP_DIALOG && DIALOG_TAG.test(source))
    .map(({ path }) => path);
}

describe("dialog usage", () => {
  it("uses AppDialog everywhere outside the primitive", () => {
    const offenders = dialogOffenders(
      walk(resolve(process.cwd(), "src")).map((file) => ({
        path: relative(process.cwd(), file).split(sep).join("/"),
        source: readFileSync(file, "utf8"),
      })),
    );
    expect(offenders).toEqual([]);
  });

  it("catches capitalized ElDialog but exempts the primitive", () => {
    expect(
      dialogOffenders([{ path: "src/pages/ProbePage.vue", source: "<ElDialog />" }]),
    ).toEqual(["src/pages/ProbePage.vue"]);
    expect(
      dialogOffenders([{ path: "src/pages/ProbePage.vue", source: "<el-dialog />" }]),
    ).toEqual(["src/pages/ProbePage.vue"]);
    expect(
      dialogOffenders([{ path: APP_DIALOG, source: "<el-dialog />" }]),
    ).toEqual([]);
    expect(
      dialogOffenders([{ path: "src/pages/ProbePage.vue", source: "<AppDialog />" }]),
    ).toEqual([]);
  });
});
