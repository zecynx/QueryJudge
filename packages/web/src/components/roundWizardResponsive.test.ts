import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/components/RoundCreateWizard.vue"), "utf8");

describe("RoundCreateWizard responsive", () => {
  it("uses AppDialog and a phone breakpoint", () => {
    expect(source).toContain("<AppDialog");
    expect(source).not.toContain("<el-dialog");
    expect(source).toContain("@media (max-width: 639px)");
  });
  it("stacks the mode grid and descriptions", () => {
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.mode-grid[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
    expect(source).toContain("useIsPhone");
    expect(source).toMatch(/:column="isPhone \? 1 : 2"/);
  });
});
