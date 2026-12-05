import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const landingSource = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");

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
  const surface = "#111113";

  it("lifts faint text to WCAG AA on the landing surface", () => {
    expect(landingSource).toContain("--text-faint: #8b8b94;");
    expect(contrast("#8b8b94", surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("lifts grade-0 numerals to WCAG AA on the landing surface", () => {
    expect(landingSource).toContain("--grade-0: #9aa3ae;");
    expect(contrast("#9aa3ae", surface)).toBeGreaterThanOrEqual(4.5);
  });
});
