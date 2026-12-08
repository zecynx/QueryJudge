import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");

describe("landing in-page navigation", () => {
  it("points every nav anchor at an existing section id", () => {
    const navTargets = [...source.matchAll(/<a class="nav-link" href="#([\w-]+)"/g)].map(
      (match) => match[1],
    );
    const sectionIds = [...source.matchAll(/<section id="([\w-]+)"/g)].map((match) => match[1]);

    expect(navTargets).toEqual(["modes", "results", "qc", "ai"]);
    for (const target of navTargets) {
      expect(sectionIds).toContain(target);
    }
    // The report section has no nav entry anymore; only the linked sections keep ids.
    expect(sectionIds).not.toContain("report");
  });

  it("keeps the demo role entries out of the sticky nav so they appear once in the hero", () => {
    const navActions = source.match(/<div class="nav-actions">[\s\S]*?<\/div>/)?.[0] ?? "";

    expect(navActions).not.toContain("navDemo");
    expect(source.match(/navDemoAdmin/g)).toHaveLength(1);
    expect(source.match(/navDemoRater/g)).toHaveLength(1);
  });

  it("puts the admin demo entry before the rater entry in the hero", () => {
    const heroActions = source.match(/<div class="hero-actions">[\s\S]*?<\/div>/)?.[0] ?? "";
    const admin = heroActions.indexOf("navDemoAdmin");
    const rater = heroActions.indexOf("navDemoRater");

    expect(admin).toBeGreaterThan(-1);
    expect(rater).toBeGreaterThan(-1);
    expect(admin).toBeLessThan(rater);
    expect(heroActions).toMatch(/variant="primary"[\s\S]*?navDemoAdmin/);
  });

  it("offsets anchor targets below the sticky nav at every breakpoint", () => {
    expect(source).toMatch(/section\[id\]\s*\{[^}]*scroll-margin-top:\s*80px/s);
    expect(source).toMatch(
      /@media \(max-width: 960px\)[\s\S]*?section\[id\]\s*\{[^}]*scroll-margin-top:\s*112px/s,
    );
    expect(source).toMatch(
      /@media \(max-width: 640px\)[\s\S]*?section\[id\]\s*\{[^}]*scroll-margin-top:\s*160px/s,
    );
  });
});
