import { describe, expect, it } from "vitest";

import messages from "./zh-CN";

/** Reads a nested locale value by dot path, e.g. dig(messages, "layout.navRounds"). */
export function dig(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, key) => {
    if (node === null || typeof node !== "object") return undefined;
    return (node as Record<string, unknown>)[key];
  }, obj);
}

// Terminology pinned by docs/superpowers/specs/2026-12-02-demo-landing-nav-copy-design.md.
describe("术语统一（2026-12-02 设计）", () => {
  const expectedValues: Array<[string, string]> = [
    ["layout.navRounds", "评测轮次"],
    ["layout.navGolden", "黄金题库"],
    ["page.myRecords.colGrade", "我的判分"],
    ["page.projectDetail.roundWizard.judging.modeLlmPanel", "双 LLM 判分"],
    ["page.projectDetail.roundWizard.judging.configALabel", "LLM 配置 A"],
    ["page.projectDetail.roundWizard.judging.configBLabel", "LLM 配置 B"],
    ["page.roundDetail.invalidations.rejudge", "重新判分"],
    [
      "page.roundDetail.invalidations.reasonDialogHint",
      "豁免后，所选比对对将直接以旧标签值定稿，不再重新判分。",
    ],
    ["page.performance.raters.colOverturned", "被仲裁翻案率"],
    ["page.performance.llmJudges.colOverturned", "被翻案率"],
    ["page.rounds.title", "评测轮次"],
    ["page.projectDetail.rounds.create", "新建评测轮次"],
    ["page.projectDetail.roundWizard.title", "新建评测轮次"],
  ];

  it.each(expectedValues)("%s = %s", (path, expected) => {
    expect(dig(messages, path)).toBe(expected);
  });

  it("禁用词零出现：评审 / 推翻 / 打分 / 金标题库", () => {
    const all = JSON.stringify(messages);
    for (const banned of ["评审", "推翻", "打分", "金标题库"]) {
      expect(all).not.toContain(banned);
    }
  });

  it("简写语境保留：轮次详情标题不改为全称", () => {
    expect(dig(messages, "page.roundDetail.title")).toBe("轮次详情");
  });
});

describe("页面副标题", () => {
  const subtitles: Array<[string, string]> = [
    ["page.rounds.subtitle", "每一轮＝一次完整的判分与指标计算，可跨轮对比"],
    ["page.queries.subtitle", "项目内全部查询，支持 CSV / JSONL 导入与自动去重"],
    ["page.querySets.subtitle", "从查询库抽样的可复用查询子集，供评测轮次直接取用"],
    ["page.goldenBank.subtitle", "人工维护的标准答案题，用于准入考试、任务内混入与 LLM 校准"],
  ];

  it.each(subtitles)("%s = %s", (path, expected) => {
    expect(dig(messages, path)).toBe(expected);
  });
});
