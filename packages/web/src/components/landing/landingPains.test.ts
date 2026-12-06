import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import PainsTriptych from "./PainsTriptych.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(PainsTriptych as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("pains triptych", () => {
  it("renders three diagram panels with their copy", () => {
    const el = mount();
    const panels = [...el.querySelectorAll<HTMLElement>(".pain-panel")];

    expect(panels).toHaveLength(3);
    for (const panel of panels) {
      const visual = panel.querySelector<HTMLElement>(".pain-visual");
      expect(visual).not.toBeNull();
      expect(visual?.getAttribute("aria-hidden")).toBe("true");
      expect(visual?.children.length).toBeGreaterThan(0);
      expect(panel.querySelector(".pain-title")?.textContent).toBeTruthy();
      expect(panel.querySelector(".pain-desc")?.textContent).toBeTruthy();
    }
    expect(el.textContent).toContain("改版前");
    expect(el.textContent).toContain("数周");
    expect(el.textContent).toContain("脚本 A");
  });
});
