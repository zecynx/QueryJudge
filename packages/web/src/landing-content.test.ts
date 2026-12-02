import { describe, expect, it } from "vitest";

import messages from "./locales/zh-CN";

interface FlowStep {
  title: string;
  desc: string;
}

// Landing content pinned by docs/superpowers/specs/2026-12-02-demo-landing-nav-copy-design.md.
describe("landing content (2026-12-02 refresh)", () => {
  const landing = messages.page.landing;

  it("flow has 6 steps with 抽样建集 second", () => {
    const flow = landing.flow as FlowStep[];
    expect(flow).toHaveLength(6);
    expect(flow[1].title).toBe("抽样建集");
  });

  it("features has 10 cards including 数据可见性 and 查询集抽样", () => {
    const titles = (landing.features as FlowStep[]).map((f) => f.title);
    expect(titles).toHaveLength(10);
    expect(titles).toContain("数据可见性");
    expect(titles).toContain("查询集抽样");
  });

  it("heroSub mentions 查询集抽样", () => {
    expect(landing.heroSub).toContain("查询集抽样");
  });

  it("deployTitle drops the inaccurate command count", () => {
    expect(landing.deployTitle).toContain("单 Worker");
    expect(landing.deployTitle).not.toContain("五条命令");
  });

  it("demo reset wording is consistent across banner, hero note, and footer", () => {
    expect(landing.heroDemoNote).toContain("03:17 (UTC)");
    expect(messages.layout.demoBanner).toContain("03:17 (UTC)");
    expect(landing.footerDemoNote).toContain("03:17 (UTC)");
  });
});
