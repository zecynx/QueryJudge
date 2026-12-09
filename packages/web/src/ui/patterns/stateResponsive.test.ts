import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("state pattern responsiveness", () => {
  it("stacks the task shell header", () => {
    const source = read("src/ui/patterns/TaskShell.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.task-shell__header\s*\{[^}]*flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.task-shell__status\s*\{[^}]*flex-wrap:\s*wrap/s);
  });
  it("stacks the empty state", () => {
    const source = read("src/ui/patterns/EmptyState.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.empty-state\s*\{[^}]*padding:/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.empty-state__description\s*\{[^}]*max-width:\s*100%/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.empty-state__actions\s*\{[^}]*width:\s*100%/s);
  });
  it("stacks the error state", () => {
    const source = read("src/ui/patterns/ErrorState.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.error-state\s*\{[^}]*flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.error-state__retry\s*\{[^}]*width:\s*100%/s);
  });
});
