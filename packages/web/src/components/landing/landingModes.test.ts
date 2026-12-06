import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import ModeGrid from "./ModeGrid.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(ModeGrid as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("HAI mode matrix", () => {
  it("renders four mode rows with one default badge", () => {
    const el = mount();
    const rows = [...el.querySelectorAll<HTMLElement>(".mode-row")];

    expect(rows).toHaveLength(4);
    expect(el.querySelectorAll(".mode-default")).toHaveLength(1);
    expect(el.querySelector(".mode-board-head")?.textContent).toContain("常规判定");
    expect(el.querySelector(".mode-board-head")?.textContent).toContain("人工角色");
    expect(el.querySelector(".mode-board-head")?.textContent).toContain("质量保障");
    expect(el.querySelector(".mode-board-head")?.textContent).toContain("产量");
    expect(el.querySelector(".mode-board-foot")?.textContent).toContain("分歧都进入人工盲仲裁");
    expect(el.querySelector(".mode-board-foot")?.textContent).toContain(
      "故障降级后的双人分歧进入仲裁",
    );

    for (const row of rows) {
      expect(row.querySelector("svg")).not.toBeNull();
      expect(row.querySelector(".mode-split-track")).not.toBeNull();
      expect(row.querySelector(".mode-human")?.textContent).toBeTruthy();
      expect(row.querySelector(".mode-quality-tag")?.textContent).toBeTruthy();
      expect(row.querySelectorAll(".mode-output .mode-dots span")).toHaveLength(4);
    }
  });

  it("separates routine votes from human arbitration", () => {
    const el = mount();
    const rows = [...el.querySelectorAll<HTMLElement>(".mode-row")].map((row) => ({
      routine: row.querySelector<HTMLElement>(".mode-routine-value")?.textContent?.trim(),
      human: row.querySelector<HTMLElement>(".mode-human-value")?.textContent?.trim(),
      ai: row.querySelector<HTMLElement>(".mode-split-ai")?.style.width,
      person: row.querySelector<HTMLElement>(".mode-split-human")?.style.width,
    }));

    expect(rows[0]).toEqual({
      routine: "AI 100 / 人 0",
      human: "疑难分歧仲裁 · 故障降级",
      ai: "100%",
      person: "0%",
    });
    expect(rows[1]).toEqual({
      routine: "AI 100 / 人 0",
      human: "全量分歧仲裁",
      ai: "100%",
      person: "0%",
    });
    expect(rows[2]).toEqual({
      routine: "AI 50 / 人 50",
      human: "常规 1 票 · 分歧仲裁",
      ai: "50%",
      person: "50%",
    });
    expect(rows[3]).toEqual({
      routine: "AI 0 / 人 100",
      human: "常规 2 票 · 专家仲裁",
      ai: "0%",
      person: "100%",
    });
  });

  it("compares quality and relative output", () => {
    const el = mount();
    const rows = [...el.querySelectorAll<HTMLElement>(".mode-row")].map((row) => ({
      quality: row.querySelector<HTMLElement>(".mode-quality-tag")?.textContent?.trim(),
      detail: row.querySelector<HTMLElement>(".mode-quality-detail")?.textContent?.trim(),
      output: row.querySelector<HTMLElement>(".mode-output-value")?.textContent?.trim(),
      on: row.querySelectorAll(".mode-output .mode-dots .is-on").length,
    }));

    expect(rows).toEqual([
      { quality: "高", detail: "校准 · 复评 · 抽检", output: "最高", on: 4 },
      { quality: "高", detail: "双模型交叉", output: "高", on: 3 },
      { quality: "很高", detail: "人工独立判定", output: "中", on: 2 },
      { quality: "最高", detail: "双盲 · 专家仲裁", output: "低", on: 1 },
    ]);
  });
});
