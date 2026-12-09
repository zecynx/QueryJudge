import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("RoundDetail responsive", () => {
  it("uses the wide page shell and 959 breakpoint", () => {
    const page = read("src/pages/RoundDetailPage.vue");
    expect(page).toContain("round-detail-page qj-page qj-page--wide");
    expect(page).not.toContain("max-width: 1280px");
    expect(page).toContain("@media (max-width: 959px)");
    expect(page).not.toContain("@media (max-width: 960px)");
    expect(page).toContain("<AppDialog");
  });
  it("wraps fetch metadata and uses min() metric grids", () => {
    const page = read("src/pages/RoundDetailPage.vue");
    expect(page).toMatch(/\.fetch-meta\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(page).toContain("minmax(min(100%, 150px), 1fr)");
  });
  it("makes panel grids and compare actions responsive", () => {
    for (const file of ["QcPanel.vue", "RoundReport.vue", "RoundCompare.vue", "RoutingReportCard.vue"]) {
      const source = read(`src/components/${file}`);
      expect(source).toContain("minmax(min(100%");
    }
    const compare = read("src/components/RoundCompare.vue");
    expect(compare).toMatch(/key:\s*"actions"[\s\S]*?mobile:\s*\{\s*action:\s*true/);
    expect(compare).toMatch(/@media \(max-width: 639px\)/);
  });
});
