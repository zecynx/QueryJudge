import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("Queries responsive", () => {
  it("uses the default page shell and mobile column metadata", () => {
    const page = read("src/pages/QueriesPage.vue");
    expect(page).toContain("queries-page qj-page");
    expect(page).not.toContain("max-width: 1120px");
    expect(page).toMatch(/key:\s*"text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(page).toMatch(/key:\s*"createdAt"[\s\S]*?mobile:\s*\{\s*order:\s*40/);
  });
  it("moves the import dialog to AppDialog and stacks its summary", () => {
    const dialog = read("src/components/QueryImportDialog.vue");
    expect(dialog).toContain("<AppDialog");
    expect(dialog).not.toContain("<el-dialog");
    expect(dialog).toMatch(/@media \(max-width: 639px\)[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
  });
});
