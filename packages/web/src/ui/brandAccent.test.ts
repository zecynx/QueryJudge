import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const tokens = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");
const theme = readFileSync(resolve(process.cwd(), "src/ui/theme.css"), "utf8");
const appButton = readFileSync(resolve(process.cwd(), "src/ui/primitives/AppButton.vue"), "utf8");
const lightLogo = readFileSync(resolve(process.cwd(), "public/logo-lockup-light.svg"), "utf8");
const darkLogo = readFileSync(resolve(process.cwd(), "public/logo-lockup.svg"), "utf8");
const markLogo = readFileSync(resolve(process.cwd(), "public/logo.svg"), "utf8");
const all = tokens + theme;

describe("brand accent is the product blue", () => {
  it("light scope uses the brand blue and solid fill family", () => {
    expect(tokens).toContain("--accent: #2563EB");
    expect(tokens).toContain("--accent-strong: #1D4ED8");
    expect(tokens).toContain("--accent-fill: #2563EB");
    expect(tokens).toContain("--accent-fill-hover: #1D4ED8");
    expect(tokens).toContain("--accent-fill-active: #1E40AF");
    expect(tokens).toContain("--on-accent: #FFFFFF");
  });

  it("dark scope keeps the light-blue text accent and deep fill", () => {
    expect(tokens).toContain("--accent: #60A5FA");
    expect(tokens).toContain("--accent-strong: #3B82F6");
    expect(tokens).toContain("--accent-fill: #2563EB");
    expect(tokens).toContain("--accent-fill-hover: #1D4ED8");
    expect(tokens).toContain("--accent-fill-active: #1E40AF");
    expect(tokens).toContain("--focus: #60A5FA");
  });

  it("ships the tint and status foreground tokens", () => {
    for (const value of [
      "--accent-on-tint: #1D4ED8",
      "--success-on-tint: #166534",
      "--warning-on-tint: #C2410C",
      "--info-on-tint: #475569",
      "--danger-on-tint: #B91C1C",
      "--on-grade: #FFFFFF",
    ]) {
      expect(tokens).toContain(value);
    }
  });

  it("defines the light and dark surfaces", () => {
    expect(tokens).toContain("--bg: #F7F8FA");
    expect(tokens).toContain("--surface: #FFFFFF");
    expect(tokens).toContain("--text: #0F172A");
    expect(tokens).toContain("--bg: #0B0D11");
    expect(tokens).toContain("--text: #F8FAFC");
  });

  it("keeps the logo assets on the brand blue", () => {
    expect(lightLogo).toContain("#2563EB");
    expect(darkLogo).toContain("#60A5FA");
    expect(markLogo).toContain("#60A5FA");
    expect(lightLogo).not.toContain("#0267FE");
    expect(darkLogo).not.toContain("#68A8FD");
    expect(markLogo).not.toContain("#68A8FD");
  });

  it("element-plus light tints moved to the blue scale", () => {
    for (const v of ["#93c5fd", "#bfdbfe", "#dbeafe", "#eff6ff"]) {
      expect(all).toContain(v);
    }
  });

  it("leaves no indigo values behind", () => {
    for (const old of [
      "#818cf8",
      "#6366f1",
      "#a5b4fc",
      "#c7d2fe",
      "#e0e7ff",
      "#eef2ff",
      "#f5f3ff",
      "129, 140, 248",
      "129,140,248",
    ]) {
      expect(all).not.toContain(old);
    }
  });

  it("maps buttons, focus and derived colors", () => {
    expect(theme).toContain("--el-color-primary: var(--accent)");
    expect(theme).toContain("--el-color-primary-dark-2: var(--accent-strong)");
    expect(theme).toContain("--el-color-primary-light-9: var(--accent-soft)");
    expect(theme).toContain(".el-button--primary:not(.is-text)");
    expect(theme).toContain("--el-button-bg-color: var(--accent-fill)");
    expect(theme).toContain("--el-button-hover-bg-color: var(--accent-fill-hover)");
    expect(theme).toContain("--el-button-outline-color: var(--focus)");
  });

  it("uses semantic foregrounds in AppButton", () => {
    expect(appButton).toContain("--el-button-text-color: var(--on-accent)");
    expect(appButton).toContain("--el-button-text-color: var(--on-danger)");
  });
});
