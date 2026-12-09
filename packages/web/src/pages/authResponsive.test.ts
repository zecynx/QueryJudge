import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("auth and misc responsive", () => {
  it("stacks login at 959", () => {
    const login = read("src/pages/LoginPage.vue");
    expect(login).toContain("@media (max-width: 959px)");
    expect(login).not.toContain("@media (max-width: 860px)");
  });
  it("tightens setup at 639", () => {
    const setup = read("src/pages/SetupPage.vue");
    expect(setup).toContain("@media (max-width: 639px)");
    expect(setup).not.toContain("@media (max-width: 520px)");
    expect(setup).toMatch(/padding:\s*var\(--space-6\)/);
  });
  it("sizes auth panels with border-box", () => {
    expect(read("src/pages/LoginPage.vue")).toMatch(
      /\.login-panel\s*\{[^}]*box-sizing:\s*border-box/s,
    );
    expect(read("src/pages/SetupPage.vue")).toMatch(
      /\.setup-card\s*\{[^}]*box-sizing:\s*border-box/s,
    );
  });
  it("uses the narrow shell for result pages", () => {
    for (const file of ["ForbiddenPage.vue", "ProjectEmptyPage.vue"]) {
      expect(read(`src/pages/${file}`)).toContain("qj-page qj-page--narrow");
    }
    // Desktop result pages keep their pre-redesign vertical position.
    expect(read("src/pages/ForbiddenPage.vue")).not.toContain("padding-top: 12vh");
  });
  it("keeps the auth theme toggle clear on phones", () => {
    const theme = read("src/ui/theme.css");
    expect(theme).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.auth-theme-toggle[\s\S]*?top:\s*8px/s);
  });
});
