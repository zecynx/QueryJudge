import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("asset pages responsive", () => {
  it("makes golden bank cards and dialogs fluid", () => {
    const page = read("src/pages/GoldenBankPage.vue");
    expect(page).toContain("golden-bank-page qj-page");
    expect(page).toMatch(/key:\s*"query_text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(page).not.toContain("<el-dialog");
    expect(page).toContain("<AppDialog");
  });
  it("makes search sources cards, single-column form and wrapping endpoints", () => {
    const page = read("src/pages/SearchSourcesPage.vue");
    expect(page).toContain("search-sources-page qj-page");
    expect(page).not.toContain("@media (max-width: 760px)");
    expect(page).toContain("@media (max-width: 959px)");
    expect(page).not.toContain("<el-dialog");
    expect(page).toContain("<AppDialog");
    expect(page).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
