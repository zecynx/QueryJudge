import { createApp, h, nextTick, type App as VueApp, type Component } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CascadeFunnel,
  CoverageBar,
  coveragePercent,
  EmptyState,
  ErrorState,
  funnelWidth,
  GradeBadge,
  MetricTile,
  PageHeader,
  SectionHeader,
  StatusBadge,
} from "../index";

const mounted: VueApp[] = [];

function mount(
  component: Component,
  props: Record<string, unknown> = {},
  slots?: Record<string, () => string>,
): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp({ render: () => h(component, props, slots) });
  app.mount(el);
  mounted.push(app);
  return el;
}

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("coveragePercent", () => {
  it("returns the share of the total as a percentage", () => {
    expect(coveragePercent(25, 100)).toBe(25);
    expect(coveragePercent(0, 0)).toBe(0);
  });

  it("clamps invalid and out-of-range values", () => {
    expect(coveragePercent(150, 100)).toBe(100);
    expect(coveragePercent(-5, 100)).toBe(0);
    expect(coveragePercent(Number.NaN, 100)).toBe(0);
  });
});

describe("funnelWidth", () => {
  it("returns a CSS percentage string", () => {
    expect(funnelWidth(50, 100)).toBe("50%");
    expect(funnelWidth(0, 0)).toBe("0%");
  });

  it("clamps out-of-range values", () => {
    expect(funnelWidth(150, 100)).toBe("100%");
    expect(funnelWidth(-10, 100)).toBe("0%");
  });
});

describe("GradeBadge", () => {
  it("renders the grade fraction with the heat-scale class", async () => {
    const el = mount(GradeBadge, { grade: 3, max: 3 });
    await nextTick();

    const badge = el.querySelector(".grade-badge");
    expect(badge).not.toBeNull();
    expect(badge?.classList.contains("grade-3")).toBe(true);
    expect(badge?.textContent).toContain("3/3");
  });
});

describe("ErrorState", () => {
  it("emits retry when the retry button is clicked", async () => {
    const onRetry = vi.fn();
    const el = mount(ErrorState, {
      title: "加载失败",
      description: "网络不可用",
      retryLabel: "重新加载",
      onRetry,
    });
    await nextTick();

    expect(el.textContent).toContain("加载失败");
    expect(el.textContent).toContain("网络不可用");
    expect(el.querySelector(".error-state")).not.toBeNull();

    const button = el.querySelector<HTMLButtonElement>(".error-state__retry");
    expect(button).not.toBeNull();
    expect(button?.textContent).toContain("重新加载");

    button?.click();
    await nextTick();

    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("CoverageBar", () => {
  it("stacks segments by percentage width and lists their counts", async () => {
    const el = mount(CoverageBar, {
      segments: [
        { key: "llm", label: "AI 独立定稿", count: 25, tone: "accent" },
        { key: "human", label: "人工一致", count: 25, tone: "grade-3" },
        { key: "arbitration", label: "仲裁", count: 50, tone: "grade-1" },
      ],
    });
    await nextTick();

    expect(el.querySelector(".coverage-bar")).not.toBeNull();
    const segments = el.querySelectorAll<HTMLElement>(".coverage-bar__segment");
    expect(segments).toHaveLength(3);
    expect(segments[0]?.style.width).toBe("25%");
    expect(segments[1]?.style.width).toBe("25%");
    expect(segments[2]?.style.width).toBe("50%");
    expect(segments[0]?.classList.contains("coverage-bar__segment--accent")).toBe(true);
    expect(segments[1]?.classList.contains("coverage-bar__segment--grade-3")).toBe(true);
    expect(segments[2]?.classList.contains("coverage-bar__segment--grade-1")).toBe(true);
    expect(el.textContent).toContain("AI 独立定稿");
    expect(el.textContent).toContain("25");
  });

  it("keeps coverage tones on the relevance scale, not status colors", async () => {
    const el = mount(CoverageBar, {
      segments: [{ key: "arbitration", label: "仲裁", count: 10, tone: "grade-2" }],
    });
    await nextTick();

    const segment = el.querySelector<HTMLElement>(".coverage-bar__segment");
    expect(segment?.classList.contains("coverage-bar__segment--grade-2")).toBe(true);
    expect(segment?.classList.contains("coverage-bar__segment--success")).toBe(false);
    expect(segment?.classList.contains("coverage-bar__segment--warning")).toBe(false);
    expect(segment?.classList.contains("coverage-bar__segment--danger")).toBe(false);

    const swatch = el.querySelector<HTMLElement>(".coverage-bar__swatch");
    expect(swatch?.classList.contains("coverage-bar__swatch--grade-2")).toBe(true);
    expect(swatch?.classList.contains("coverage-bar__swatch--success")).toBe(false);
  });

  it("renders an empty track without segments", async () => {
    const el = mount(CoverageBar, { segments: [] });
    await nextTick();

    expect(el.querySelector(".coverage-bar__segment")).toBeNull();
    expect(el.querySelector(".coverage-bar__track")).not.toBeNull();
  });
});

describe("CascadeFunnel", () => {
  it("renders each stage with a proportional bar, count, and detail", async () => {
    const el = mount(CascadeFunnel, {
      stages: [
        { key: "all", label: "全量 pairs", count: 100 },
        { key: "escalated", label: "升级", count: 40, detail: "置信度 / 审计" },
      ],
    });
    await nextTick();

    const stages = el.querySelectorAll<HTMLElement>(".cascade-funnel__stage");
    expect(stages).toHaveLength(2);

    const bars = el.querySelectorAll<HTMLElement>(".cascade-funnel__bar");
    expect(bars[0]?.style.width).toBe("100%");
    expect(bars[1]?.style.width).toBe("40%");
    expect(el.textContent).toContain("全量 pairs");
    expect(el.textContent).toContain("置信度 / 审计");
  });
});

describe("MetricTile", () => {
  it("renders label, mono value, hint, and tone class", async () => {
    const el = mount(MetricTile, {
      label: "AI 独立定稿",
      value: 42,
      hint: "占全部 pairs",
      tone: "success",
    });
    await nextTick();

    const tile = el.querySelector(".metric-tile");
    expect(tile).not.toBeNull();
    expect(tile?.classList.contains("metric-tile--success")).toBe(true);
    expect(el.textContent).toContain("AI 独立定稿");
    expect(el.textContent).toContain("42");
    expect(el.textContent).toContain("占全部 pairs");
  });
});

describe("StatusBadge", () => {
  it("renders the label and tone class", async () => {
    const el = mount(StatusBadge, { label: "运行中", tone: "accent" });
    await nextTick();

    const badge = el.querySelector(".status-badge");
    expect(badge).not.toBeNull();
    expect(badge?.classList.contains("status-badge--accent")).toBe(true);
    expect(el.textContent).toContain("运行中");
  });
});

describe("PageHeader", () => {
  it("renders title, subtitle, meta, and actions", async () => {
    const el = mount(
      PageHeader,
      { title: "运行台", subtitle: "最近一轮评测" },
      {
        meta: () => "更新于 5 分钟前",
        actions: () => "新建评测",
      },
    );
    await nextTick();

    expect(el.querySelector(".page-header")).not.toBeNull();
    expect(el.textContent).toContain("运行台");
    expect(el.textContent).toContain("最近一轮评测");
    expect(el.textContent).toContain("更新于 5 分钟前");
    expect(el.textContent).toContain("新建评测");
  });
});

describe("SectionHeader", () => {
  it("renders title, description, and actions", async () => {
    const el = mount(
      SectionHeader,
      { title: "升级漏斗", description: "按现有 routing-report 聚合" },
      { actions: () => "查看明细" },
    );
    await nextTick();

    expect(el.querySelector(".section-header")).not.toBeNull();
    expect(el.textContent).toContain("升级漏斗");
    expect(el.textContent).toContain("按现有 routing-report 聚合");
    expect(el.textContent).toContain("查看明细");
  });
});

describe("EmptyState", () => {
  it("renders title, description, and actions", async () => {
    const el = mount(
      EmptyState,
      { title: "还没有评测轮次", description: "创建第一个 AI 级联评测" },
      { actions: () => "新建评测" },
    );
    await nextTick();

    expect(el.querySelector(".empty-state")).not.toBeNull();
    expect(el.textContent).toContain("还没有评测轮次");
    expect(el.textContent).toContain("创建第一个 AI 级联评测");
    expect(el.textContent).toContain("新建评测");
  });
});
