import { describe, expect, it } from "vitest";

import messages from "./locales/zh-CN";

// Landing content pinned by docs/superpowers/specs/2026-12-05-landing-repositioning-design.md.
describe("landing content (repositioning)", () => {
  const landing = messages.page.landing;

  it("hero leads with the product name and the Human-AI collaboration promise", () => {
    expect(landing.heroTitle).toBe("AI 驱动的搜索相关性评估");
    expect(landing.heroTitleLines).toEqual(["AI 驱动的", "搜索相关性评估"]);
    expect(landing.heroSubLines).toHaveLength(2);
    expect(landing.heroSubLines[0]).toContain("Human-AI 协同评测");
    expect(landing.heroSubLines[0]).not.toContain("全量判定");
  });

  it("hero board labels its illustrative data", () => {
    expect(landing.heroBoard.sampleBadge).toBe("示例数据");
    expect(landing.heroBoard.ndcg).toContain("NDCG");
  });

  it("pains describe the three search-lead headaches", () => {
    expect(landing.painsTitle).toBe("搜索评测的常见痛点");
    expect(landing.pains).toHaveLength(3);
  });

  it("mode grid has four modes in AI-first order", () => {
    expect(landing.modesTitle).toBe("HAI 协同评测");
    expect(landing.modes.map((mode) => mode.key)).toEqual([
      "cascade",
      "panel",
      "humanLlm",
      "human",
    ]);
    expect(landing.modesNote).toBe(
      "默认 AI 级联；其余模式在自动化、质量保障与成本之间灵活取舍。",
    );
    // The grid is a tradeoff, not a monotonic dial: cascade keeps a small
    // human backstop, panel needs none, then mixed/human cards rise.
    expect(landing.modes[0].humanLoad).toBeGreaterThan(0);
    expect(landing.modes[1].humanLoad).toBe(0);
    expect(landing.modes[2].humanLoad).toBe(50);
    expect(landing.modes[3].humanLoad).toBe(100);
  });

  it("flow has three steps ending in review and arbitration", () => {
    expect(landing.flow).toHaveLength(3);
    expect(landing.flow[0].title).toContain("搜索源");
    expect(landing.flow[2].title).toContain("复核");
  });

  it("results section promises metrics, comparison, and drilldown", () => {
    expect(landing.resultsTitle).toBe("评测结果与多轮对比");
    expect(landing.resultsSampleNote).toBe("示例数据");
    expect(landing.resultsScrollHint).toContain("滑动");
    expect(landing.resultsDrillNote).toContain("下钻");
  });

  it("quality control has its own four mechanisms", () => {
    expect(landing.qcTitle).toBe("评测质量控制");
    expect(landing.qc.map((item) => item.title)).toEqual([
      "校准门禁",
      "黄金题持续监测",
      "双盲与盲仲裁",
      "审计抽样",
    ]);
  });

  it("AI support lists five capabilities with only the report marked coming soon", () => {
    expect(landing.aiTitle).toBe("AI 支持");
    expect(landing.aiNote).toBe("降低评测成本");
    expect(landing.aiComingSoon).toBe("Coming soon");
    expect(landing.ai.map((item) => item.title)).toEqual([
      "AI 级联",
      "多模型评测员",
      "增量复用",
      "开放 API 与 MCP",
      "AI 分析报告",
    ]);
    expect(landing.ai.map((item) => ("comingSoon" in item ? item.comingSoon : false))).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it("deploy copy is database-agnostic", () => {
    expect(landing.deployTitle).toBe("部署与开源");
    expect(landing.deployNote).toContain("SQLite");
    expect(landing.deployNote).toContain("PostgreSQL");
    expect(landing.deployNote).not.toContain("单 Worker");
  });

  it("landing copy drops internal workflow jargon", () => {
    const copy = JSON.stringify(landing);
    for (const banned of ["定稿", "升级", "兜底"]) {
      expect(copy).not.toContain(banned);
    }
  });

  it("frames the page as one sample headphone case", () => {
    expect(landing.caseLabel).toBe("示例案例");
    expect(landing.caseTitle).toContain("耳机类目排序改版");
    expect(landing.caseNote).toContain("同一组查询");
    expect(landing.caseQuerySetName).toBe("耳机类目 · 核心查询集");
  });

  it("demo reset wording is consistent across banner and footer", () => {
    expect(landing.footerDemoNote).toContain("03:17 (UTC)");
    expect(messages.layout.demoBanner).toContain("03:17 (UTC)");
    expect(landing).not.toHaveProperty("heroDemoNote");
  });
});
