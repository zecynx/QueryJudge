import { describe, expect, it } from "vitest";

import messages from "./locales/zh-CN";

// Landing content pinned by docs/superpowers/plans/2026-12-04-ai-first-ui-p3.md.
describe("landing content (AI-first)", () => {
  const landing = messages.page.landing;

  it("hero leads with the AI cascade default", () => {
    expect(landing.heroTitle).toBe("AI 跑量，人判边缘。");
    expect(landing.heroSub).toContain("AI 级联");
  });

  it("mode ladder has four rows in AI-first order", () => {
    expect(landing.modes.map((mode) => mode.key)).toEqual([
      "cascade",
      "panel",
      "humanLlm",
      "human",
    ]);
    expect(landing.modesNote).toBe("默认 AI 级联；其余模式在自动化、保障与成本之间取舍。");
    // The ladder is a tradeoff, not a monotonic dial: cascade keeps a small
    // human backstop, panel needs none, then mixed/human rows rise.
    expect(landing.modes[0].humanLoad).toBeGreaterThan(0);
    expect(landing.modes[1].humanLoad).toBe(0);
    expect(landing.modes[2].humanLoad).toBe(50);
    expect(landing.modes[3].humanLoad).toBe(100);
  });

  it("flow has three steps ending in escalation handling", () => {
    expect(landing.flow).toHaveLength(3);
    expect(landing.flow[0].title).toContain("搜索源");
    expect(landing.flow[2].desc).toContain("升级");
  });

  it("features has the six AI-governance capabilities", () => {
    const titles = landing.features.map((feature) => feature.title);
    expect(titles).toHaveLength(6);
    expect(titles).toEqual(["校准门禁", "黄金题", "盲仲裁", "增量复用", "指标钻取", "API / MCP"]);
  });

  it("deployTitle keeps the single-Worker claim", () => {
    expect(landing.deployTitle).toContain("单 Worker");
  });

  it("demo reset wording is consistent across banner, hero note, and footer", () => {
    expect(landing.heroDemoNote).toContain("03:17 (UTC)");
    expect(messages.layout.demoBanner).toContain("03:17 (UTC)");
    expect(landing.footerDemoNote).toContain("03:17 (UTC)");
  });
});
