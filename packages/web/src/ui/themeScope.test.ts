import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const tokens = read("src/ui/tokens.css");
const theme = read("src/ui/theme.css");
const layout = read("src/components/AppLayout.vue");
const landing = read("src/pages/LandingPage.vue");
const login = read("src/pages/LoginPage.vue");
const setup = read("src/pages/SetupPage.vue");
const index = read("index.html");

describe("global theme scope", () => {
  it("removes every page-level dark-surface", () => {
    for (const source of [tokens, theme, landing, login, setup]) {
      expect(source).not.toContain(".dark-surface");
      expect(source).not.toContain("dark-surface");
    }
  });

  it("keeps the theme on html and off AppLayout lifecycle", () => {
    expect(tokens).toMatch(/html\.dark\s*\{/);
    expect(theme).toContain("html.dark");
    expect(layout).not.toContain('classList.add("dark")');
    expect(layout).not.toContain('classList.remove("dark")');
  });

  it("renders a toggle on every surface", () => {
    for (const source of [layout, landing, login, setup]) {
      expect(source).toContain("ThemeToggle");
    }
  });

  it("uses BrandLockup in all five touchpoints", () => {
    expect(landing).toMatch(/<BrandLockup[^>]*:width="108"[^>]*:height="17"/);
    expect(landing).toMatch(/<BrandLockup[^>]*:width="76"[^>]*:height="12"/);
    expect(login).toMatch(/<BrandLockup[^>]*:width="191"[^>]*:height="30"/);
    expect(setup).toMatch(/<BrandLockup[^>]*:width="108"[^>]*:height="17"/);
    expect(layout).toMatch(/<BrandLockup[^>]*:width="102"[^>]*:height="16"/);
  });

  it("boots the stored theme before first paint without asking the OS", () => {
    expect(index).toContain("qj-theme");
    expect(index).toContain('classList.toggle("dark"');
    expect(index).not.toContain("prefers-color-scheme");
  });

  it("keeps the auth toggle out of content flow", () => {
    expect(theme).toContain(".auth-theme-toggle");
    expect(theme).toContain("position: fixed");
    expect(login).toContain("padding-top: max(var(--space-8), 56px);");
    expect(setup).toContain("padding-top: max(var(--space-8), 56px);");
  });
});
