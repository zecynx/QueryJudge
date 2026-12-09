import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("page pattern responsiveness", () => {
  it("stacks the page header below 640px", () => {
    const source = read("src/ui/patterns/PageHeader.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.page-header\s*\{[^}]*flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.page-header__actions\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(source).toContain("font-size: 18px");
  });

  it("stacks the section header below 640px", () => {
    const source = read("src/ui/patterns/SectionHeader.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.section-header\s*\{[^}]*flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.section-header__actions\s*\{[^}]*flex-wrap:\s*wrap/s);
  });

  it("uses 959px and makes filter fields full width below 640px", () => {
    const source = read("src/ui/patterns/FilterBar.vue");
    expect(source).toContain("@media (max-width: 959px)");
    expect(source).not.toContain("@media (max-width: 960px)");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.filter-bar__fields[\s\S]*?flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?width:\s*100%/s);
  });
});
