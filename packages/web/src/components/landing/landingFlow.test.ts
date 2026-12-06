import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import FlowConsole from "./FlowConsole.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(FlowConsole as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("flow console", () => {
  it("renders three sample screens and their steps", () => {
    const el = mount();
    const steps = [...el.querySelectorAll<HTMLElement>(".console-step")];

    expect(steps).toHaveLength(3);
    for (const step of steps) {
      const panel = step.querySelector<HTMLElement>(".console-panel");
      expect(panel).not.toBeNull();
      expect(panel?.getAttribute("aria-hidden")).toBe("true");
      expect(step.querySelector(".console-chrome")).not.toBeNull();
      expect(step.querySelector(".console-title")?.textContent).toBeTruthy();
      expect(step.querySelector(".console-desc")?.textContent).toBeTruthy();
    }
    expect(el.textContent).toContain("REST");
    expect(el.textContent).toContain("Elasticsearch");
    expect(el.textContent).toContain("Solr");
    expect(el.textContent).toContain("固定查询集");
    expect(el.textContent).toContain("校准门禁");
    expect(el.textContent).toContain("转人工");
    expect(el.textContent).toContain("抽检");
    expect(el.textContent).toContain("示例界面");
    expect(el.querySelector(".console-panel button")).toBeNull();

    const chips = [...el.querySelectorAll<HTMLElement>(".console-chips span")].map((chip) =>
      chip.textContent?.trim(),
    );
    expect(chips).toEqual(["无线降噪耳机", "入耳式降噪耳机", "适合小耳道的无线耳机"]);

    expect(el.textContent).toContain("耳机类目 · 核心查询集");
    const setField = el.querySelector<HTMLElement>(".console-field");
    expect(setField?.querySelector("strong")?.textContent).toBe("耳机类目 · 核心查询集");
  });
});
