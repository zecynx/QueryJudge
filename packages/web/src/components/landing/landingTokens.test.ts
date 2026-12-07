import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const landingSource = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");
const tokens = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((offset) => channel(Number.parseInt(value.slice(offset, offset + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

describe("landing surface tokens", () => {
  it("keeps light faint text and grade-0 numerals at AA on paper", () => {
    expect(tokens).toContain("--text-faint: #636C79;");
    expect(tokens).toContain("--grade-0: #6B7280;");
    expect(contrast("#636C79", "#FAFAF7")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#6B7280", "#FAFAF7")).toBeGreaterThanOrEqual(4.5);
  });

  it("scopes the lifted dark values to html.dark", () => {
    expect(landingSource).toContain(":global(html.dark) .landing");
    expect(landingSource).toContain("--text-faint: #8b8b94;");
    expect(landingSource).toContain("--grade-0: #9aa3ae;");
    expect(contrast("#8b8b94", "#111113")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#9aa3ae", "#111113")).toBeGreaterThanOrEqual(4.5);
  });
});
