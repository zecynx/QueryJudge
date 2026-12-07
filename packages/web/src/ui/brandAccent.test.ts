import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const tokens = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");
const theme = readFileSync(resolve(process.cwd(), "src/ui/theme.css"), "utf8");
const appButton = readFileSync(resolve(process.cwd(), "src/ui/primitives/AppButton.vue"), "utf8");
const all = tokens + theme;

describe("brand accent is the logo blue", () => {
  it("light scope uses the light-logo blue and solid fill family", () => {
    expect(tokens).toContain("--accent: #0267FE");
    expect(tokens).toContain("--accent-strong: #0252CC");
    expect(tokens).toContain("--accent-fill: #0267FE");
    expect(tokens).toContain("--accent-fill-hover: #0252CC");
    expect(tokens).toContain("--accent-fill-active: #013E9E");
    expect(tokens).toContain("--on-accent: #FFFFFF");
  });

  it("dark scope keeps the light-blue text accent and adds the deep fill", () => {
    expect(tokens).toContain("--accent: #68A8FD");
    expect(tokens).toContain("--accent-strong: #4593F2");
    expect(tokens).toContain("--accent-fill: #2E6BE0");
    expect(tokens).toContain("--accent-fill-hover: #3370E6");
    expect(tokens).toContain("--accent-fill-active: #2A63D4");
    expect(tokens).toContain("--focus: #68A8FD");
  });

  it("ships the tint and status foreground tokens", () => {
    for (const value of [
      "--accent-on-tint: #0252CC",
      "--success-on-tint: #166534",
      "--warning-on-tint: #92400E",
      "--info-on-tint: #475569",
      "--danger-on-tint: #BE123C",
      "--on-grade: #FFFFFF",
    ]) {
      expect(tokens).toContain(value);
    }
  });

  it("defines the light and dark surfaces", () => {
    expect(tokens).toContain("--bg: #FAFAF7");
    expect(tokens).toContain("--surface: #FFFFFF");
    expect(tokens).toContain("--text: #1A1D21");
    expect(tokens).toContain("--bg: #09090b");
    expect(tokens).toContain("--text: #fafafa");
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
