import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const ALLOWED = new Set([639, 959, 1279]);
const SOURCE_EXTENSIONS = [".vue", ".css", ".scss", ".less", ".sass"];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = resolve(dir, name);
    return statSync(full).isDirectory()
      ? walk(full)
      : SOURCE_EXTENSIONS.some((extension) => full.endsWith(extension))
        ? [full]
        : [];
  });
}

/** Width clauses tolerate any media prelude: `screen and (...)`, no space after
 *  `@media`, newlines, and px/em/rem units. Any min-width is outside this
 *  desktop-first contract. Functional queries have no width clause and pass. */
const WIDTH_QUERY = /\(\s*(min|max)-width\s*:\s*([\d.]+)(px|em|rem)\s*\)/gi;
/** CSS media range syntax (`width <= 800px`, `800px <= width`, chained forms)
 *  cannot be expressed as the exact `(max-width: 639/959/1279px)` contract. */
const RANGE_QUERY =
  /\bwidth\s*[<>]=?\s*[\d.]+(?:px|em|rem)\b|\b[\d.]+(?:px|em|rem)\s*[<>]=?\s*width\b/i;

export function breakpointViolations(source: string): string[] {
  const violations = new Set<string>();
  for (const block of source.matchAll(/@media([^{]*)\{/gi)) {
    const prelude = (block[1] ?? "").trim();
    if (RANGE_QUERY.test(prelude)) violations.add(`@media ${prelude}`);
    for (const width of prelude.matchAll(WIDTH_QUERY)) {
      const [, kind, value, unit] = width;
      const px = Number(value);
      const allowed =
        kind?.toLowerCase() === "max" &&
        unit?.toLowerCase() === "px" &&
        ALLOWED.has(px);
      if (!allowed) violations.add(`@media ${prelude}`);
    }
  }
  return [...violations];
}

function workbenchFiles(): string[] {
  return walk(resolve(process.cwd(), "src"))
    .map((file) => relative(process.cwd(), file).split(sep).join("/"))
    .filter((file) => file !== "src/pages/LandingPage.vue")
    .filter((file) => !file.startsWith("src/components/landing/"));
}

describe("responsive tokens", () => {
  it("defines the container, shell, padding and tap tokens", () => {
    const tokens = read("src/ui/tokens.css");
    for (const line of [
      "--content-narrow: 860px",
      "--content-default: 1120px",
      "--content-wide: 1280px",
      "--content-form: 440px",
      "--shell-aside: 220px",
      "--shell-aside-compact: 184px",
      "--shell-header: 56px",
      "--shell-header-phone: 48px",
      "--page-pad: 24px",
      "--tap-min: 36px",
      "--tap-primary: 40px",
    ]) expect(tokens).toContain(line);
    expect(tokens).toMatch(/@media \(max-width: 959px\)[\s\S]*?--page-pad: 16px/);
    expect(tokens).toMatch(/@media \(max-width: 639px\)[\s\S]*?--page-pad: 12px/);
  });

  it("defines the page shell primitives", () => {
    const layout = read("src/ui/layout.css");
    expect(layout).toContain(".qj-page {");
    expect(layout).toMatch(/\.qj-page--narrow\s*\{\s*max-width:\s*var\(--content-narrow\);/);
    expect(layout).toMatch(/\.qj-page--wide\s*\{\s*max-width:\s*var\(--content-wide\);/);
    expect(layout).toMatch(/\.qj-page--form\s*\{\s*max-width:\s*var\(--content-form\);/);
    expect(layout).toContain("minmax(min(100%, 150px), 1fr)");
    expect(layout).toContain("@media (pointer: coarse)");
    expect(layout).toContain(".qj-page .el-button--primary");
  });

  it("raises touch targets outside .qj-page on coarse pointers", () => {
    const layout = read("src/ui/layout.css");
    const coarse = layout.slice(layout.indexOf("@media (pointer: coarse)"));
    for (const selector of [
      ".app-dialog .el-dialog__footer .el-button",
      ".data-table__card-actions .el-button",
      ".queue-card .queue-card-expand",
      ".nav-drawer-logout",
      ".auth-theme-toggle",
    ]) {
      expect(coarse).toContain(selector);
    }
    expect(coarse).toContain("var(--tap-primary)");
    expect(coarse).toContain("var(--tap-min)");
  });

  it("imports layout.css between tokens and theme", () => {
    const main = read("src/main.ts");
    expect(main.indexOf("./ui/tokens.css")).toBeLessThan(main.indexOf("./ui/layout.css"));
    expect(main.indexOf("./ui/layout.css")).toBeLessThan(main.indexOf("./ui/theme.css"));
  });

  it("uses only the allowed breakpoints in the foundation files", () => {
    for (const file of ["src/ui/tokens.css", "src/ui/layout.css"]) {
      expect(breakpointViolations(read(file)), file).toEqual([]);
    }
  });

  it("uses only the allowed breakpoints across every workbench file", () => {
    for (const file of workbenchFiles()) {
      expect(breakpointViolations(read(file)), file).toEqual([]);
    }
  });
});

describe("breakpoint gate self-tests", () => {
  it.each([
    "@media screen and (max-width: 800px) { .a { color: red; } }",
    "@media(max-width:800px) { .a { color: red; } }",
    "@media\n  (max-width: 800px) { .a { color: red; } }",
    "@media (max-width: 79.98em) { .a { color: red; } }",
    "@media (min-width: 800px) { .a { color: red; } }",
    "@media (max-width: 639.5px) { .a { color: red; } }",
    "@media (width <= 800px) { .a { color: red; } }",
    "@media (800px <= width) { .a { color: red; } }",
    "@media (400px < width < 800px) { .a { color: red; } }",
    "@media (width <= 79.98em) { .a { color: red; } }",
  ])("rejects %s", (source) => {
    expect(breakpointViolations(source).length).toBeGreaterThan(0);
  });

  it.each([
    "@media (max-width: 639px) { .a { color: red; } }",
    "@media (max-width: 959px) { .a { color: red; } }",
    "@media (max-width: 1279px) { .a { color: red; } }",
    "@media screen and (max-width: 959px) { .a { color: red; } }",
    "@media (pointer: coarse) { .a { color: red; } }",
    "@media (prefers-reduced-motion: reduce) { .a { color: red; } }",
    "@media (hover: hover) { .a { color: red; } }",
  ])("accepts %s", (source) => {
    expect(breakpointViolations(source)).toEqual([]);
  });
});
