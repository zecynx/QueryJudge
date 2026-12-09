import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/PerformancePage.vue"), "utf8");

describe("Performance responsive", () => {
  it("uses the page shell and full-width filters", () => {
    expect(source).toContain("performance-page qj-page");
    expect(source).not.toContain("max-width: 1120px");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.date-range[\s\S]*?max-width:\s*100%/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.round-select[\s\S]*?width:\s*100%/s);
  });
  it("includes date picker padding in its width", () => {
    const datePicker = readFileSync(
      resolve(process.cwd(), "src/ui/primitives/AppDatePicker.vue"),
      "utf8",
    );
    expect(datePicker).toMatch(/\.app-date-picker\s*\{[^}]*box-sizing:\s*border-box/s);
  });
  it("orders the judgment card fields with query first", () => {
    expect(source).toMatch(/key:\s*"query_text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(source).toMatch(/key:\s*"product_title"[\s\S]*?mobile:\s*\{\s*order:\s*10/);
    expect(source).toMatch(/key:\s*"grade"[\s\S]*?mobile:\s*\{\s*order:\s*20/);
    expect(source).toMatch(/key:\s*"source"[\s\S]*?mobile:\s*\{\s*order:\s*30/);
    expect(source).toMatch(/key:\s*"reason"[\s\S]*?mobile:\s*\{\s*order:\s*40/);
    expect(source).toMatch(/key:\s*"created_at"[\s\S]*?mobile:\s*\{\s*order:\s*50/);
  });
});
