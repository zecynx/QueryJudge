import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((offset) =>
    channel(Number.parseInt(value.slice(offset, offset + 2), 16)),
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

function blend(foreground: string, background: string, alpha: number): string {
  const parse = (hex: string) =>
    [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  const [r1, g1, b1] = parse(foreground);
  const [r2, g2, b2] = parse(background);
  const mix = (a: number, b: number) => Math.round(a * alpha + b * (1 - alpha));
  return `#${[mix(r1, r2), mix(g1, g2), mix(b1, b2)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

const tokens = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");
const theme = readFileSync(resolve(process.cwd(), "src/ui/theme.css"), "utf8");
const dataTable = readFileSync(resolve(process.cwd(), "src/ui/patterns/DataTable.vue"), "utf8");

describe("theme contrast", () => {
  it("keeps light body and metadata text at AA", () => {
    expect(contrast("#1A1D21", "#FAFAF7")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#4F5763", "#FAFAF7")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#636C79", "#FAFAF7")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#0267FE", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps filled buttons readable in both themes", () => {
    expect(contrast("#FFFFFF", "#0267FE")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#0252CC")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#2E6BE0")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#3370E6")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#2A63D4")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#2E6BE0", "#09090B")).toBeGreaterThanOrEqual(3);
  });

  it("keeps status fills readable", () => {
    expect(contrast("#FFFFFF", "#BE123C")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#B45309")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#09090B", "#FB7185")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#09090B", "#FBBF24")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps text on tint readable in light mode", () => {
    expect(contrast("#0252CC", blend("#0267FE", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#166534", blend("#15803D", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#92400E", blend("#B45309", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#475569", blend("#64748B", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps grade and focus colors accessible", () => {
    for (const grade of ["#6B7280", "#C2410C", "#A16207", "#15803D"]) {
      expect(contrast("#FFFFFF", grade)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("#0267FE", "#FFFFFF")).toBeGreaterThanOrEqual(3);
    expect(contrast("#68A8FD", "#09090B")).toBeGreaterThanOrEqual(3);
  });

  it("keeps loading overlays readable in both themes", () => {
    const lightMask = blend("#1A1D21", "#FFFFFF", 0.32);
    const darkMask = blend("#09090B", "#111113", 0.72);
    expect(contrast("#1A1D21", lightMask)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FAFAFA", darkMask)).toBeGreaterThanOrEqual(4.5);

    expect(theme).toContain(".el-loading-mask .el-loading-spinner .el-loading-text");
    expect(theme).toContain(".el-loading-mask .el-loading-spinner .path");
    expect(theme).toContain("stroke: var(--text)");
    expect(dataTable).toMatch(/\.data-table__loading\s*\{[^}]*color:\s*var\(--text\)/);
  });

  it("pins the exact light/dark token values", () => {
    for (const token of [
      "--bg: #FAFAF7",
      "--surface: #FFFFFF",
      "--surface-raised: #F4F4EF",
      "--surface-hover: #EDEDE7",
      "--line: #E3E4DE",
      "--line-strong: #C9CCC5",
      "--text: #1A1D21",
      "--text-muted: #4F5763",
      "--text-faint: #636C79",
      "--accent: #0267FE",
      "--accent-fill: #2E6BE0",
      "--success: #15803D",
      "--warning: #B45309",
      "--danger: #BE123C",
      "--info: #64748B",
      "--grade-0: #6B7280",
      "--grade-1: #C2410C",
      "--grade-2: #A16207",
      "--grade-3: #15803D",
    ]) {
      expect(tokens).toContain(token);
    }
  });

  it("keeps dark metadata text at AA on every surface", () => {
    const dark = tokens.slice(tokens.indexOf("html.dark {"));
    const value = (name: string) => {
      const match = dark.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
      expect(match, name).not.toBeNull();
      return match![1];
    };
    const faint = value("--text-faint");
    for (const surface of ["--bg", "--surface", "--surface-raised"]) {
      expect(contrast(faint, value(surface)), `${faint} on ${surface}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });
});
