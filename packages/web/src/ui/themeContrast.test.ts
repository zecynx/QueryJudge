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
const gradeBadge = readFileSync(resolve(process.cwd(), "src/ui/patterns/GradeBadge.vue"), "utf8");
const warningSources = [
  "src/pages/DashboardPage.vue",
  "src/pages/ApiTokensPage.vue",
  "src/pages/LlmConfigsPage.vue",
  "src/pages/PerformancePage.vue",
  "src/components/InvalidationCompare.vue",
  "src/components/InvalidationQueue.vue",
  "src/components/RoundReport.vue",
  "src/ui/patterns/ModeCard.vue",
  "src/ui/patterns/MetricTile.vue",
].map((path) => readFileSync(resolve(process.cwd(), path), "utf8"));

describe("theme contrast", () => {
  it("keeps light body and metadata text at AA", () => {
    expect(contrast("#0F172A", "#F7F8FA")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#475569", "#F7F8FA")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#5D6B7E", "#F7F8FA")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#2563EB", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps filled buttons readable in both themes", () => {
    expect(contrast("#FFFFFF", "#2563EB")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#1D4ED8")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#1E40AF")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#2563EB", "#0B0D11")).toBeGreaterThanOrEqual(3);
  });

  it("keeps warning text at AA on light surfaces", () => {
    expect(contrast("#C2410C", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#C2410C", "#F1F3F6")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#C2410C", blend("#EA580C", "#FFFFFF", 0.1))).toBeGreaterThanOrEqual(4.5);
    for (const source of warningSources) {
      expect(source).not.toMatch(/(?<![\w-])color:\s*var\(--warning\)/);
      expect(source).not.toMatch(/--el-button-(?:hover-|active-)?text-color:\s*var\(--warning\)/);
    }
  });

  it("keeps status fills readable", () => {
    expect(contrast("#FFFFFF", "#DC2626")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#C2410C")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#0B0D11", "#FB7185")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#0B0D11", "#FBBF24")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps text on tint readable in light mode", () => {
    expect(contrast("#1D4ED8", blend("#2563EB", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#166534", blend("#15803D", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#C2410C", blend("#EA580C", "#FFFFFF", 0.1))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#475569", blend("#64748B", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps grade and focus colors accessible", () => {
    for (const grade of ["#475569", "#DC2626", "#0369A1", "#15803D"]) {
      expect(contrast("#FFFFFF", grade)).toBeGreaterThanOrEqual(4.5);
    }
    for (const grade of ["#94A3B8", "#FB923C", "#FACC15", "#34D399"]) {
      expect(contrast("#0B0D11", grade)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("#2563EB", "#FFFFFF")).toBeGreaterThanOrEqual(3);
    expect(contrast("#60A5FA", "#0B0D11")).toBeGreaterThanOrEqual(3);
  });

  it("keeps grade badge text readable on its tinted background", () => {
    expect(gradeBadge).toContain("color: var(--text)");
    expect(gradeBadge).toContain("--grade-tone");
    expect(gradeBadge).toContain("10%");
    const lightGrades = ["#475569", "#DC2626", "#0369A1", "#15803D"];
    for (const grade of lightGrades) {
      for (const surface of ["#FFFFFF", "#F1F3F6"]) {
        const tint = blend(grade, surface, 0.1);
        expect(contrast("#0F172A", tint), `${grade} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    const darkGrades = ["#94A3B8", "#FB923C", "#FACC15", "#34D399"];
    for (const grade of darkGrades) {
      for (const surface of ["#12151B", "#191D26"]) {
        const tint = blend(grade, surface, 0.1);
        expect(contrast("#F8FAFC", tint), `${grade} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps loading overlays readable in both themes", () => {
    const lightMask = blend("#0F172A", "#FFFFFF", 0.32);
    const darkMask = blend("#0B0D11", "#12151B", 0.72);
    expect(contrast("#0F172A", lightMask)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#F8FAFC", darkMask)).toBeGreaterThanOrEqual(4.5);

    expect(theme).toContain(".el-loading-mask .el-loading-spinner .el-loading-text");
    expect(theme).toContain(".el-loading-mask .el-loading-spinner .path");
    expect(theme).toContain("stroke: var(--text)");
    expect(dataTable).toMatch(/\.data-table__loading\s*\{[^}]*color:\s*var\(--text\)/);
  });

  it("pins the exact light/dark token values", () => {
    for (const token of [
      "--bg: #F7F8FA",
      "--surface: #FFFFFF",
      "--surface-raised: #F1F3F6",
      "--surface-hover: #E8ECF2",
      "--line: #E2E6EC",
      "--line-strong: #CBD2DC",
      "--text: #0F172A",
      "--text-muted: #475569",
      "--text-faint: #5D6B7E",
      "--accent: #2563EB",
      "--accent-fill: #2563EB",
      "--accent-fill-hover: #1D4ED8",
      "--success: #15803D",
      "--warning: #EA580C",
      "--warning-on-tint: #C2410C",
      "--danger: #DC2626",
      "--info: #64748B",
      "--grade-0: #475569",
      "--grade-0: #94A3B8",
      "--grade-1: #DC2626",
      "--grade-2: #0369A1",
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
