import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");

describe("landing hero actions", () => {
  it("lets the flex gap own button spacing so the stacked demo entries align on mobile", () => {
    // Element Plus adds margin-left to adjacent .el-button elements. The hero
    // uses gap instead; without a reset the second demo button keeps that
    // margin, shifts right and overflows its 100% width when actions stack.
    const rule = source.match(/\.hero-actions :deep\(\.app-button\)\s*\{([^}]*)\}/s)?.[1] ?? "";

    expect(rule).toMatch(/margin-left:\s*0/);
  });
});
