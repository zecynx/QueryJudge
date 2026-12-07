import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("theme cleanup", () => {
  it("removes legacy hardcoded grays", () => {
    for (const path of [
      "src/components/RoundCreateWizard.vue",
      "src/pages/ProjectEmptyPage.vue",
      "src/pages/ForbiddenPage.vue",
    ]) {
      expect(read(path)).not.toContain("#909399");
    }
  });

  it("derives the wrong-row tint from the danger token", () => {
    const source = read("src/pages/LlmConfigsPage.vue");
    expect(source).not.toContain("rgba(248, 113, 113, 0.12)");
    expect(source).toContain("color-mix(in srgb, var(--danger) 12%, transparent)");
  });
});
