import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const ALLOWED = new Set([639, 959, 1279]);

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

  it("imports layout.css between tokens and theme", () => {
    const main = read("src/main.ts");
    expect(main.indexOf("./ui/tokens.css")).toBeLessThan(main.indexOf("./ui/layout.css"));
    expect(main.indexOf("./ui/layout.css")).toBeLessThan(main.indexOf("./ui/theme.css"));
  });

  it("uses only the allowed breakpoints in the foundation files", () => {
    for (const file of ["src/ui/tokens.css", "src/ui/layout.css"]) {
      const source = read(file);
      for (const match of source.matchAll(/@media \(max-width:\s*(\d+)px\)/g)) {
        expect(ALLOWED.has(Number(match[1])), `${file}: ${match[1]}px`).toBe(true);
      }
    }
  });
});
