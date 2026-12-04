import { describe, expect, it } from "vitest";

import {
  JUDGING_MODES,
  defaultJudgingMode,
  estimateHumanJudgments,
  modeMeta,
} from "./judgingModes";

describe("JUDGING_MODES", () => {
  it("orders the judging modes AI-first", () => {
    expect(JUDGING_MODES).toEqual(["llm_cascade", "llm_panel", "human_llm", "human"]);
  });
});

describe("defaultJudgingMode", () => {
  it.each([
    [0, "human"],
    [1, "human"],
    [2, "llm_cascade"],
    [3, "llm_cascade"],
  ] as const)("with %i enabled config(s) defaults to %s", (count, expected) => {
    expect(defaultJudgingMode(count)).toBe(expected);
  });
});

describe("estimateHumanJudgments", () => {
  it("counts two human judgments per pair for the human mode", () => {
    expect(estimateHumanJudgments("human", 10)).toBe(20);
  });

  it("counts one human judgment per pair for the human_llm mode", () => {
    expect(estimateHumanJudgments("human_llm", 10)).toBe(10);
  });

  it("estimates no human judgments for the AI-only modes", () => {
    expect(estimateHumanJudgments("llm_panel", 10)).toBe(0);
    expect(estimateHumanJudgments("llm_cascade", 10)).toBe(0);
  });
});

describe("modeMeta", () => {
  const titleKeys = {
    llm_cascade: "page.projectDetail.roundWizard.judging.modeCascadeTitle",
    llm_panel: "page.projectDetail.roundWizard.judging.modePanelTitle",
    human_llm: "page.projectDetail.roundWizard.judging.modeHumanLlmTitle",
    human: "page.projectDetail.roundWizard.judging.modeHumanTitle",
  } as const;

  it("returns the four card copy keys for every mode", () => {
    for (const mode of JUDGING_MODES) {
      const meta = modeMeta(mode);
      expect(Object.keys(meta).sort()).toEqual([
        "descKey",
        "humanLoadKey",
        "suitableKey",
        "titleKey",
      ]);
      expect(meta.titleKey).toBe(titleKeys[mode]);
      expect(meta.descKey).toContain("Desc");
      expect(meta.humanLoadKey).toContain("HumanLoad");
      expect(meta.suitableKey).toContain("Suitable");
    }
  });
});
