import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const tokens = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");
const theme = readFileSync(resolve(process.cwd(), "src/ui/theme.css"), "utf8");
const all = tokens + theme;

describe("brand accent is the logo blue", () => {
  it("dark scope uses the logo blue family", () => {
    expect(tokens).toContain("--accent: #68A8FD");
    expect(tokens).toContain("--accent-strong: #4593F2");
    expect(tokens).toContain("--accent-soft: rgba(104, 168, 253, 0.12)");
    expect(tokens).toContain("--focus: rgba(104, 168, 253, 0.45)");
  });

  it("light fallback uses the light-logo blue", () => {
    expect(tokens).toContain("--accent: #0267FE");
    expect(tokens).toContain("--accent-strong: #0252CC");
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

  it("keeps dark-scope el derived colors as var() references", () => {
    expect(theme).toContain("--el-color-primary-dark-2: var(--accent-strong)");
    expect(theme).toContain("--el-color-primary-light-9: var(--accent-soft)");
  });
});
