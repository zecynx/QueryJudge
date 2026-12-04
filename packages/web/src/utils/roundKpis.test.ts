import { describe, expect, it } from "vitest";

import { roundKpis } from "./roundKpis";

const COVERAGE = {
  reused: 4,
  human_agreed: 3,
  human_llm: 2,
  llm: 7,
  arbitration: 1,
  resample_overturns: 0,
};

describe("roundKpis", () => {
  it("maps the five coverage buckets and routing token savings", () => {
    expect(roundKpis(COVERAGE, { token_savings: 0.42 }, null)).toEqual({
      aiOnly: 7,
      aiInvolved: 9,
      humanInvolved: 6,
      arbitration: 1,
      reused: 4,
      tokenSavings: 0.42,
    });
  });

  it("keeps reused out of the AI-only bucket", () => {
    const kpis = roundKpis({ ...COVERAGE, reused: 99, llm: 2 }, null, null);

    expect(kpis.aiOnly).toBe(2);
    expect(kpis.aiInvolved).toBe(4);
    expect(kpis.reused).toBe(99);
  });

  it("returns null token savings when routing is missing", () => {
    expect(roundKpis(COVERAGE, null, null).tokenSavings).toBeNull();
    expect(roundKpis(COVERAGE, undefined, null).tokenSavings).toBeNull();
  });

  it("returns null coverage KPIs when metrics are missing", () => {
    expect(roundKpis(null, { token_savings: 0.3 }, null)).toEqual({
      aiOnly: null,
      aiInvolved: null,
      humanInvolved: null,
      arbitration: null,
      reused: null,
      tokenSavings: 0.3,
    });
  });
});
