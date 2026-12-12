import { createApp, nextTick, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import V3RunConsole from "./V3RunConsole.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  createApp(V3RunConsole as Component).mount(el);
  return el;
}

function panel(el: HTMLElement, key: string): HTMLElement | null {
  return el.querySelector<HTMLElement>(`#run-panel-${key}`);
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("v3 run console", () => {
  it("shows three labelled steps and advances from build to review", async () => {
    const el = mount();
    const tabs = [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

    expect(tabs).toHaveLength(3);
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      expect.stringContaining("接入搜索源"),
      expect.stringContaining("新建评测轮次"),
      expect.stringContaining("处理复核"),
    ]);
    expect(el.textContent).toContain("选择搜索源");
    expect(panel(el, "connect")?.style.display).not.toBe("none");
    expect(panel(el, "run")?.style.display).toBe("none");

    tabs[1]?.click();
    await nextTick();
    expect(el.textContent).toContain("创建并运行");
    expect(panel(el, "run")?.style.display).not.toBe("none");
    expect(panel(el, "review")?.style.display).toBe("none");

    el.querySelector<HTMLButtonElement>(".run-next")?.click();
    await nextTick();
    expect(el.textContent).toContain("6 条待复核");
    expect(el.textContent).toContain("查看完整报告");
    expect(panel(el, "review")?.style.display).not.toBe("none");
  });

  it("keeps every tab reachable by keyboard", () => {
    const el = mount();
    const tabs = [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.every((tab) => tab.tabIndex === 0)).toBe(true);
  });
});
