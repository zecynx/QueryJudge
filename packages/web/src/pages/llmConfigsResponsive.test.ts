import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/LlmConfigsPage.vue"), "utf8");

describe("LlmConfigs responsive", () => {
  it("uses the wide shell, one-column roster and 639 metric breakpoint", () => {
    expect(source).toContain("llm-configs-page qj-page qj-page--wide");
    expect(source).not.toContain("max-width: 1180px");
    expect(source).toMatch(/@media \(max-width: 959px\)[\s\S]*?\.roster-grid[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
    expect(source).not.toContain("@media (max-width: 720px)");
    expect(source).toContain("@media (max-width: 639px)");
  });
  it("moves dialogs to AppDialog and makes the calibration detail responsive", () => {
    expect(source).not.toContain("<el-dialog");
    expect(source).toContain("<AppDialog");
    expect(source).toContain("useIsPhone");
    expect(source).toMatch(/key:\s*"config_name"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(source).toMatch(/key:\s*"detail"[\s\S]*?mobile:\s*\{\s*action:\s*true/);
  });
  it("puts the calibration loading mask on the scroll wrapper, not the wide table", () => {
    expect(source).toMatch(
      /<div v-loading="detailLoading" class="qj-scroll-x calibration-detail-scroll">\s*<el-table/s,
    );
    expect(source).not.toMatch(/<el-table\s+v-loading="detailLoading"/);
  });
});
