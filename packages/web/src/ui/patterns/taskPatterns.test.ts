import { createApp, h, nextTick, type App as VueApp, type Component } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../../i18n";
import {
  DataTable,
  GradeScale,
  ModeCard,
  QueryProductCard,
  TaskShell,
} from "../index";

const mounted: VueApp[] = [];

type SlotFn = (...args: never[]) => unknown;

function mount(
  component: Component,
  props: Record<string, unknown> = {},
  slots?: Record<string, SlotFn>,
): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp({ render: () => h(component, props, slots) });
  app.use(i18n);
  app.mount(el);
  mounted.push(app);
  return el;
}

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("ModeCard", () => {
  it("emits select with its mode when clicked", async () => {
    const onSelect = vi.fn();
    const el = mount(ModeCard, {
      mode: "llm_cascade",
      title: "AI 级联",
      description: "主力单票，低置信度升级",
      meta: [
        { label: "人力", value: "低" },
        { label: "成本", value: "低" },
      ],
      selected: false,
      onSelect,
    });
    await nextTick();

    const card = el.querySelector<HTMLButtonElement>(".mode-card");
    expect(card).not.toBeNull();
    expect(card?.tagName).toBe("BUTTON");
    expect(card?.type).toBe("button");
    expect(el.textContent).toContain("AI 级联");
    expect(el.textContent).toContain("主力单票，低置信度升级");
    expect(el.textContent).toContain("人力");
    expect(el.textContent).toContain("低");

    card?.click();
    await nextTick();

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("llm_cascade");
  });

  it("renders selected and disabled states without emitting when disabled", async () => {
    const onSelect = vi.fn();
    const el = mount(ModeCard, {
      mode: "llm_panel",
      title: "AI 评审团",
      description: "多模型投票",
      meta: [],
      selected: true,
      disabled: true,
      disabledReason: "需要至少 2 个启用的 AI 评分员",
      onSelect,
    });
    await nextTick();

    const card = el.querySelector<HTMLButtonElement>(".mode-card");
    expect(card?.classList.contains("mode-card--selected")).toBe(true);
    expect(card?.classList.contains("mode-card--disabled")).toBe(true);
    expect(card?.getAttribute("aria-disabled")).toBe("true");
    expect(el.textContent).toContain("需要至少 2 个启用的 AI 评分员");

    card?.click();
    await nextTick();

    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("GradeScale", () => {
  it("renders one button per level and emits the selected grade", async () => {
    const onUpdate = vi.fn();
    const el = mount(GradeScale, {
      modelValue: null,
      levels: 4,
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    const buttons = el.querySelectorAll<HTMLButtonElement>(".grade-scale__button");
    expect(buttons).toHaveLength(4);

    buttons[3]?.click();
    await nextTick();

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith(3);
  });

  it("marks the current value and ignores clicks while disabled", async () => {
    const onUpdate = vi.fn();
    const el = mount(GradeScale, {
      modelValue: 2,
      levels: 4,
      disabled: true,
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    const buttons = el.querySelectorAll<HTMLButtonElement>(".grade-scale__button");
    expect(buttons[2]?.classList.contains("is-selected")).toBe(true);
    expect(buttons[2]?.getAttribute("aria-pressed")).toBe("true");

    buttons[0]?.click();
    await nextTick();

    expect(onUpdate).not.toHaveBeenCalled();
  });
});

describe("TaskShell", () => {
  it("renders the kind label, session count, and default slot", async () => {
    const el = mount(
      TaskShell,
      { kind: "rating", completed: 3, total: 10 },
      {
        default: () => "任务正文",
        footer: () => "提交区",
      },
    );
    await nextTick();

    expect(el.querySelector(".task-shell")).not.toBeNull();
    expect(el.textContent).toContain("标注");
    expect(el.textContent).toContain("3");
    expect(el.textContent).toContain("10");
    expect(el.textContent).toContain("任务正文");
    expect(el.textContent).toContain("提交区");
  });

  it("labels arbitration mode without exposing round or golden-task wording", async () => {
    const el = mount(
      TaskShell,
      { kind: "arbitration", completed: 1 },
      { default: () => "仲裁正文" },
    );
    await nextTick();

    expect(el.textContent).toContain("仲裁");
    expect(el.textContent).toContain("1");
    expect(el.textContent).not.toMatch(/轮次|round|黄金|golden|resample/i);
  });

  it("does not leak unknown blind-state attributes to the DOM", async () => {
    const el = mount(
      TaskShell,
      {
        kind: "rating",
        completed: 1,
        roundId: "round-42",
        taskKind: "golden",
      },
      { default: () => "任务正文" },
    );
    await nextTick();

    expect(el.innerHTML).not.toMatch(/round-42|golden|taskkind|roundid/i);
  });
});

describe("QueryProductCard", () => {
  it("renders the query and product snapshot", async () => {
    const el = mount(QueryProductCard, {
      queryText: "无线降噪耳机",
      product: {
        title: "某品牌降噪耳机",
        category: "数码",
        image_url: "https://example.test/headphones.png",
        price: 899,
        attrs: { 颜色: "黑" },
      },
    });
    await nextTick();

    expect(el.querySelector(".query-product-card")).not.toBeNull();
    expect(el.textContent).toContain("无线降噪耳机");
    expect(el.textContent).toContain("某品牌降噪耳机");
    expect(el.textContent).toContain("数码");
    expect(el.textContent).toContain("899");
    expect(el.textContent).toContain("颜色");
  });

  it("shows a fallback instead of throwing when the image fails", async () => {
    const el = mount(QueryProductCard, {
      queryText: "无线降噪耳机",
      product: {
        title: "某品牌降噪耳机",
        category: null,
        image_url: "https://example.test/broken.png",
        price: null,
        attrs: null,
      },
    });
    await nextTick();

    const image = el.querySelector<HTMLImageElement>(".query-product-card__image");
    expect(image).not.toBeNull();
    image?.dispatchEvent(new Event("error"));
    await nextTick();

    expect(el.querySelector(".query-product-card__image-fallback")).not.toBeNull();
    expect(el.textContent).toContain("图片加载失败");
    expect(el.textContent).toContain("未知");
  });

  it("renders the missing-product placeholder when product is null", async () => {
    const el = mount(QueryProductCard, {
      queryText: "无线降噪耳机",
      product: null,
    });
    await nextTick();

    expect(el.textContent).toContain("商品信息缺失");
  });
});

describe("DataTable", () => {
  it("renders column labels, rows, mono cells, and custom cell slots", async () => {
    const el = mount(DataTable, {
      columns: [
        { key: "name", label: "名称" },
        { key: "score", label: "得分", align: "right", mono: true },
      ],
      rows: [
        { name: "alpha", score: 12 },
        { name: "beta", score: 7 },
      ],
    });
    await nextTick();
    await nextTick();

    expect(el.querySelector(".data-table")).not.toBeNull();
    expect(el.textContent).toContain("名称");
    expect(el.textContent).toContain("得分");
    expect(el.textContent).toContain("alpha");
    expect(el.textContent).toContain("12");

    const mono = el.querySelector<HTMLElement>(".data-table__cell--mono");
    expect(mono).not.toBeNull();
    expect(mono?.classList.contains("font-mono")).toBe(true);
    expect(mono?.textContent).toContain("12");
  });

  it("prefers the scoped cell slot over the raw value", async () => {
    const el = mount(
      DataTable,
      {
        columns: [{ key: "name", label: "名称" }],
        rows: [{ name: "alpha" }],
      },
      {
        "cell-name": (({ row }: { row: Record<string, unknown> }) =>
          `Q:${String(row.name)}`) as SlotFn,
      },
    );
    await nextTick();
    await nextTick();

    expect(el.textContent).toContain("Q:alpha");
  });

  it("renders loading and empty copy", async () => {
    const loadingEl = mount(DataTable, {
      columns: [{ key: "name", label: "名称" }],
      rows: [],
      loading: true,
      emptyText: "暂无记录",
    });
    await nextTick();

    expect(loadingEl.textContent).toContain("加载中");
    expect(loadingEl.textContent).not.toContain("暂无记录");

    const emptyEl = mount(DataTable, {
      columns: [{ key: "name", label: "名称" }],
      rows: [],
      emptyText: "暂无记录",
    });
    await nextTick();
    await nextTick();

    expect(emptyEl.textContent).toContain("暂无记录");
  });
});
