import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");

describe("landing hierarchy", () => {
  it("marks seven chapters with numbers only", () => {
    const indices = [...source.matchAll(/class="section-index"[^>]*>(\d{2})</g)].map(
      (match) => match[1],
    );
    expect(indices).toEqual(["01", "02", "03", "04", "05", "06", "07"]);
  });

  it("keeps chapter numbers as muted metadata without a rule", () => {
    expect(source).toMatch(/\.section-index\s*\{[^}]*color:\s*var\(--text-faint\)/s);
    expect(source).not.toMatch(/\.section-index\s*\{[^}]*border-right/s);
  });

  it("promotes HAI to its own chapter and renumbers results", () => {
    expect(source).toMatch(/id="modes"[^>]*section--band/);
    expect(source).toMatch(/id="results"[\s\S]*?section-index[^>]*>04</);
    expect(source).toContain('class="case-strip"');
  });

  it("renders the three-step flow as a console", () => {
    expect(source).toContain("<FlowConsole");
    expect(source).not.toContain('class="flow-num"');
  });

  it("replaces the mode ladder with the HAI comparison board", () => {
    expect(source).not.toContain("mode-index");
    expect(source).toContain("<ModeGrid");
  });

  it("renders the pains triptych", () => {
    expect(source).toContain("<PainsTriptych");
  });

  it("keeps the hero background decorative and behind the copy", () => {
    expect(source).toContain("<RelevanceField");
    expect(source).toContain('class="hero-field"');
    expect(source).toMatch(/\.hero-field\s*\{[^}]*position:\s*absolute/s);
    expect(source).toMatch(/\.hero-copy[\s\S]*?position:\s*relative/s);
  });

  it("renders the quality gate map", () => {
    expect(source).toContain("<QualityGates");
  });

  it("replaces AI pillar cards with a capability stack", () => {
    expect(source).toContain("<AiCapabilityStack");
    expect(source).not.toContain("pillar--wide");
  });

  it("renders the deploy topology", () => {
    expect(source).toContain("<DeployTopology");
  });

  it("leaves no old ladder or pillar layout behind", () => {
    expect(source).not.toContain("pillar-grid");
    expect(source).not.toContain("pillar--wide");
    expect(source).not.toContain('class="flow-num"');
    expect(source).not.toContain("mode-index");
    expect(source).not.toContain("mode-ladder");
    expect(source).not.toContain("modes-block");
  });

  it("only forces 80vh on wide desktops", () => {
    expect(source).toMatch(/\.section\s*\{[^}]*min-height:\s*80vh/s);
    expect(source).toMatch(
      /@media \(max-width: 1024px\)[\s\S]*?\.section\s*\{[^}]*min-height:\s*auto[^}]*padding:\s*72px 0/s,
    );
  });
});
