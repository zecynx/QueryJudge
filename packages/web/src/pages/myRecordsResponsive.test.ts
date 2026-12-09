import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/MyRecordsPage.vue"), "utf8");

describe("MyRecords responsive", () => {
  it("uses the page shell and full-width status filter", () => {
    expect(source).toContain("my-records-page qj-page");
    expect(source).not.toContain("max-width: 1120px");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.status-filter\s*\{[^}]*width:\s*100%/s);
  });
  it("orders the mobile card fields", () => {
    expect(source).toMatch(/key:\s*"query_text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(source).toMatch(/key:\s*"product_title"[\s\S]*?mobile:\s*\{\s*order:\s*10/);
    expect(source).toMatch(/key:\s*"status"[\s\S]*?mobile:\s*\{\s*order:\s*20/);
    expect(source).toMatch(/key:\s*"grade"[\s\S]*?mobile:\s*\{\s*order:\s*30/);
    expect(source).toMatch(/key:\s*"source"[\s\S]*?mobile:\s*\{\s*order:\s*40/);
    expect(source).toMatch(/key:\s*"reason"[\s\S]*?mobile:\s*\{\s*order:\s*50/);
    expect(source).toMatch(/key:\s*"submitted_at"[\s\S]*?mobile:\s*\{\s*order:\s*60/);
  });
});
