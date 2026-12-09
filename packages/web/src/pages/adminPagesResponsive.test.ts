import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("admin pages responsive", () => {
  it("moves dialogs and adds mobile metadata", () => {
    for (const file of ["MembersPage.vue", "ProjectManagementPage.vue", "ApiTokensPage.vue"]) {
      const source = read(`src/pages/${file}`);
      expect(source).toContain("qj-page");
      expect(source).toContain("<AppDialog");
      expect(source).not.toContain("<el-dialog");
      expect(source).toContain("mobile:");
    }
  });
  it("uses 959 for the token guide and wraps secrets", () => {
    const tokens = read("src/pages/ApiTokensPage.vue");
    expect(tokens).not.toContain("@media (max-width: 1100px)");
    expect(tokens).toContain("@media (max-width: 959px)");
    expect(tokens).toMatch(/overflow-wrap:\s*anywhere/);
  });
  it("marks project actions as mobile actions", () => {
    const projects = read("src/pages/ProjectManagementPage.vue");
    expect(projects).toMatch(/key:\s*"actions"[\s\S]*?mobile:\s*\{\s*action:\s*true/);
  });
});
