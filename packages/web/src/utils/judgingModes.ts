/**
 * Judging-mode capability cards for the round-create wizard (Task 7).
 *
 * The four modes are ordered AI-first: the wizard renders them in
 * `JUDGING_MODES` order and defaults to `llm_cascade` whenever the project
 * has at least two enabled AI reviewers. The copy lives in `zh-CN.ts`;
 * this module only maps a mode to its i18n keys so the template stays
 * declarative and the ordering/default/estimate rules stay unit-testable.
 */

export type JudgingMode = "llm_cascade" | "llm_panel" | "human_llm" | "human";

/** AI-first order used by the mode cards. */
export const JUDGING_MODES: readonly JudgingMode[] = [
  "llm_cascade",
  "llm_panel",
  "human_llm",
  "human",
];

export interface ModeMeta {
  titleKey: string;
  descKey: string;
  humanLoadKey: string;
  suitableKey: string;
}

const META: Record<JudgingMode, ModeMeta> = {
  llm_cascade: {
    titleKey: "page.projectDetail.roundWizard.judging.modeCascadeTitle",
    descKey: "page.projectDetail.roundWizard.judging.modeCascadeDesc",
    humanLoadKey: "page.projectDetail.roundWizard.judging.modeCascadeHumanLoad",
    suitableKey: "page.projectDetail.roundWizard.judging.modeCascadeSuitable",
  },
  llm_panel: {
    titleKey: "page.projectDetail.roundWizard.judging.modePanelTitle",
    descKey: "page.projectDetail.roundWizard.judging.modePanelDesc",
    humanLoadKey: "page.projectDetail.roundWizard.judging.modePanelHumanLoad",
    suitableKey: "page.projectDetail.roundWizard.judging.modePanelSuitable",
  },
  human_llm: {
    titleKey: "page.projectDetail.roundWizard.judging.modeHumanLlmTitle",
    descKey: "page.projectDetail.roundWizard.judging.modeHumanLlmDesc",
    humanLoadKey: "page.projectDetail.roundWizard.judging.modeHumanLlmHumanLoad",
    suitableKey: "page.projectDetail.roundWizard.judging.modeHumanLlmSuitable",
  },
  human: {
    titleKey: "page.projectDetail.roundWizard.judging.modeHumanTitle",
    descKey: "page.projectDetail.roundWizard.judging.modeHumanDesc",
    humanLoadKey: "page.projectDetail.roundWizard.judging.modeHumanHumanLoad",
    suitableKey: "page.projectDetail.roundWizard.judging.modeHumanSuitable",
  },
};

export function modeMeta(mode: JudgingMode): ModeMeta {
  return META[mode];
}

/** Cascade needs two enabled configs (primary + secondary); otherwise the
 *  trust-preserving default is the plain human double-review mode. */
export function defaultJudgingMode(enabledConfigCount: number): JudgingMode {
  return enabledConfigCount >= 2 ? "llm_cascade" : "human";
}

/** Expected number of human judgments for a known pair count: human mode is
 *  double-blind (two votes), human_llm keeps one human vote, and the AI-only
 *  modes carry no per-pair human judgment. */
export function estimateHumanJudgments(mode: JudgingMode, pairCount: number): number {
  if (mode === "human") return pairCount * 2;
  if (mode === "human_llm") return pairCount;
  return 0;
}
