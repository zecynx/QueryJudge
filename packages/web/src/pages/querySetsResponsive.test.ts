import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("QuerySets responsive", () => {
  it("uses the page shell and 959 form breakpoint", () => {
    const page = read("src/pages/QuerySetsPage.vue");
    expect(page).toContain("query-sets-page qj-page");
    expect(page).toContain("@media (max-width: 959px)");
    expect(page).not.toContain("@media (max-width: 760px)");
    expect(page).toMatch(/key:\s*"name"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(page).toMatch(/key:\s*"text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
  });
  it("moves the wizard to AppDialog and caps the quota popover", () => {
    const wizard = read("src/components/QuerySetWizardDialog.vue");
    expect(wizard).toContain("<AppDialog");
    expect(wizard).not.toContain("<el-dialog");
    expect(wizard).toContain("@media (max-width: 639px)");
    expect(wizard).toMatch(/width:\s*min\(320px,\s*calc\(100vw - 48px\)\)/);
    expect(wizard).not.toContain("@media (max-width: 640px)");
  });
});
