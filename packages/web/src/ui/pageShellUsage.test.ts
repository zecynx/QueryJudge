import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const AUTH_OR_REDIRECT = new Set([
  "LandingPage.vue",
  "NewLandingV3Page.vue",
  "LoginPage.vue",
  "SetupPage.vue",
  "RoundRedirectPage.vue",
]);
const CLASS_ATTRIBUTE = /:?class\s*=\s*["']([^"']*)["']/g;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = resolve(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".vue") ? [full] : [];
  });
}

/** A standalone `qj-page` class token in a static `class="..."` attribute.
 *  Bound `:class` arrays/objects and quoted expressions are not detected. */
export function hasPageShell(source: string): boolean {
  for (const match of source.matchAll(CLASS_ATTRIBUTE)) {
    if ((match[1] ?? "").split(/\s+/).includes("qj-page")) return true;
  }
  return false;
}

describe("page shell usage", () => {
  it("gives every workbench page the shared shell", () => {
    const dir = resolve(process.cwd(), "src/pages");
    const offenders = walk(dir)
      .filter((file) => !AUTH_OR_REDIRECT.has(file.slice(dir.length + 1)))
      .filter((file) => !hasPageShell(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("ignores shell modifiers and prose when detecting the class token", () => {
    expect(hasPageShell('<div class="exam-page qj-page qj-page--narrow" />')).toBe(true);
    expect(hasPageShell("<div :class=\"'qj-page--wide'\" />")).toBe(false);
    expect(hasPageShell("<!-- qj-page --><div class=\"other\" />")).toBe(false);
  });
});
