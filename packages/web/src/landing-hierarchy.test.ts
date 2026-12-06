import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");

describe("landing hierarchy", () => {
  it("marks six chapters with numbers only", () => {
    const indices = [...source.matchAll(/class="section-index"[^>]*>(\d{2})</g)].map(
      (match) => match[1],
    );
    expect(indices).toEqual(["01", "02", "03", "04", "05", "06"]);
  });

  it("demotes chapter numbers below section titles", () => {
    expect(source).toMatch(/\.section-index\s*\{[^}]*color:\s*var\(--text-faint\)/s);
    expect(source).toMatch(/\.section-index\s*\{[^}]*border-right:\s*1px solid var\(--line\)/s);
  });

  it("replaces flow step numbers with an icon pipeline", () => {
    expect(source).not.toContain('class="flow-num"');
    expect(source).toContain("LandingIcon");
    expect(source).toContain("flowIcons");
  });

  it("replaces the mode ladder with the 2x2 ModeGrid", () => {
    expect(source).not.toContain("mode-index");
    expect(source).toContain("<ModeGrid");
  });

  it("gives every pillar an icon and widens the coming-soon AI card", () => {
    expect(source).toContain("const painIcons");
    expect(source).toContain("const qcIcons");
    expect(source).toContain("const aiIcons");
    expect(source).toContain("'pillar--wide': item.comingSoon");
  });
});
