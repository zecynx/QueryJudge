import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import QualityGates from "./QualityGates.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(QualityGates as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("quality gates", () => {
  it("renders four gate stations and four notes", () => {
    const el = mount();

    expect(el.querySelectorAll(".gate-station")).toHaveLength(4);
    expect(el.querySelectorAll(".gate-note")).toHaveLength(4);
    expect(el.querySelector(".gate-map")?.getAttribute("aria-hidden")).toBe("true");
    for (const title of ["校准门禁", "标准题持续监测", "双盲与盲仲裁", "审计抽样"]) {
      expect(el.textContent).toContain(title);
    }
    expect(el.textContent).toContain("未达标 · 不进入评测");
    expect(el.textContent).toContain("分歧 · 转仲裁");
    expect(el.textContent).toContain("按比例抽检");
  });
});
