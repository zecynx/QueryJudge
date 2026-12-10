import { describe, expect, it } from "vitest";

import {
  coverageKpis,
  pickFocusRound,
  roundModeLabel,
  type Coverage,
  type RoundSummary,
} from "./dashboard";

const DONE_OLD: RoundSummary = {
  id: "r-old",
  name: "旧轮次",
  status: "done",
  createdAt: "2026-11-01T00:00:00.000Z",
  pairCounts: { finalized: 10 },
};

const DONE_NEW: RoundSummary = {
  id: "r-new",
  name: "新轮次",
  status: "done",
  createdAt: "2026-12-01T00:00:00.000Z",
  pairCounts: { finalized: 10 },
};

const IN_PROGRESS: RoundSummary = {
  id: "r-live",
  name: "进行中轮次",
  status: "rating",
  createdAt: "2026-11-15T00:00:00.000Z",
  pairCounts: { rating: 4, finalized: 6 },
};

describe("pickFocusRound", () => {
  const DRAFT_NEW: RoundSummary = {
    id: "r-draft",
    name: "草稿",
    status: "draft",
    createdAt: "2026-12-09T00:00:00.000Z",
  };
  const DRAFT_OLD: RoundSummary = {
    ...DRAFT_NEW,
    id: "r-draft-old",
    createdAt: "2026-12-05T00:00:00.000Z",
  };

  it("prefers an active round over a newer draft and a newer done round", () => {
    expect(pickFocusRound([DONE_NEW, DRAFT_NEW, IN_PROGRESS])?.id).toBe("r-live");
  });

  it("prefers a draft over done rounds when nothing is active", () => {
    expect(pickFocusRound([DONE_NEW, DRAFT_OLD, DRAFT_NEW])?.id).toBe("r-draft");
  });

  it("picks the most recently created round when nothing is active or draft", () => {
    expect(pickFocusRound([DONE_OLD, DONE_NEW])?.id).toBe("r-new");
  });

  it("picks the newest in-progress round when several are open", () => {
    const olderOpen: RoundSummary = {
      ...IN_PROGRESS,
      id: "r-live-old",
      createdAt: "2026-11-10T00:00:00.000Z",
    };
    expect(pickFocusRound([olderOpen, IN_PROGRESS])?.id).toBe("r-live");
  });

  it("returns null for an empty project", () => {
    expect(pickFocusRound([])).toBeNull();
  });
});

describe("coverageKpis", () => {
  const coverage: Coverage = {
    reused: 4,
    human_agreed: 3,
    human_llm: 2,
    llm: 5,
    arbitration: 1,
    resample_overturns: 1,
  };

  it("maps existing coverage fields to the dashboard KPIs", () => {
    expect(coverageKpis(coverage)).toEqual({
      aiOnly: 5,
      aiInvolved: 7,
      humanInvolved: 6,
      arbitration: 1,
      reused: 4,
    });
  });

  it("returns all zeros when coverage is unavailable", () => {
    expect(coverageKpis(null)).toEqual({
      aiOnly: 0,
      aiInvolved: 0,
      humanInvolved: 0,
      arbitration: 0,
      reused: 0,
    });
  });
});

describe("roundModeLabel", () => {
  it("passes the four supported judging modes through", () => {
    expect(roundModeLabel("llm_cascade")).toBe("llm_cascade");
    expect(roundModeLabel("llm_panel")).toBe("llm_panel");
    expect(roundModeLabel("human_llm")).toBe("human_llm");
    expect(roundModeLabel("human")).toBe("human");
  });

  it("falls back to the human mode for unknown values", () => {
    expect(roundModeLabel("legacy_mode")).toBe("human");
  });
});
