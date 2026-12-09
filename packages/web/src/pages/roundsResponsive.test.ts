import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/RoundsPage.vue"), "utf8");

describe("Rounds responsive", () => {
  it("uses DataTable and the page shell", () => {
    expect(source).toContain("rounds-page qj-page");
    expect(source).toContain("<DataTable");
    expect(source).not.toContain("<el-table");
    expect(source).not.toContain("max-width: 1120px");
  });
  it("declares mobile card metadata for the round columns", () => {
    expect(source).toMatch(/key:\s*"name"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(source).toMatch(/key:\s*"status"[\s\S]*?mobile:\s*\{\s*order:\s*10/);
    expect(source).toMatch(/key:\s*"progress"[\s\S]*?mobile:\s*\{\s*order:\s*20/);
    expect(source).toMatch(/key:\s*"createdAt"[\s\S]*?mobile:\s*\{\s*order:\s*30/);
  });
});
