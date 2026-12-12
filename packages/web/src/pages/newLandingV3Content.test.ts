import { describe, expect, it } from "vitest";

import { nl3 } from "./newLandingV3Content";

describe("v3 landing content", () => {
  it("keeps the hero to three short, intentional lines", () => {
    expect(nl3.hero.titleLines).toEqual(["搜索改版，", "上线前就知道", "变好还是变差"]);
    expect(nl3.hero.titleLines.join("")).toBe("搜索改版，上线前就知道变好还是变差");
    for (const line of nl3.hero.titleLines) {
      expect(line.length).toBeLessThanOrEqual(6);
    }
  });

  it("keeps the full argument in order", () => {
    expect(nl3.problem.rows).toHaveLength(3);
    expect(nl3.how.steps).toHaveLength(3);
    expect(nl3.trust.gates).toHaveLength(4);
    expect(nl3.modes.rows).toHaveLength(4);
    expect(nl3.compare.rows).toHaveLength(5);
    expect(nl3.faq.items).toHaveLength(6);
  });

  it("labels each mode's AI/human split explicitly", () => {
    expect(nl3.modes.rows.map((mode) => mode.aiShare)).toEqual([100, 100, 50, 0]);
    for (const mode of nl3.modes.rows) {
      expect(mode.need.length).toBeGreaterThan(0);
      expect(mode.human.length).toBeGreaterThan(0);
      expect(mode.desc.length).toBeGreaterThan(0);
    }
  });

  it("frames the 30-second promise as a walkthrough, not the actual run", () => {
    expect(nl3.finalCta.title.join("")).toContain("看完");
    expect(nl3.finalCta.title.join("")).not.toContain("走完");
    expect(nl3.finalCta.noteSelfHosted).toContain("几小时");
  });

  it("keeps the deploy chain to three legible steps", () => {
    expect(nl3.dev.chain.map((step) => step.value)).toEqual([
      "Docker / Node 22",
      "SQLite / PostgreSQL",
      "Cloudflare Workers",
    ]);
  });
});
