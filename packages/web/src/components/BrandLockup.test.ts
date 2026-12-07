import { createApp, type App as VueApp, type Component } from "vue";
import { afterEach, describe, expect, it } from "vitest";

import BrandLockup from "./BrandLockup.vue";
import source from "./BrandLockup.vue?raw";

const mounted: VueApp[] = [];

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

function mount(props: Record<string, unknown> = {}): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(BrandLockup as Component, props);
  app.mount(el);
  mounted.push(app);
  return el;
}

describe("BrandLockup", () => {
  it("renders both theme variants at the requested size", () => {
    const el = mount({ width: 108, height: 17 });
    const images = el.querySelectorAll<HTMLImageElement>(".brand-mark img");
    expect(images).toHaveLength(2);
    expect(images[0]?.getAttribute("src")).toBe("/logo-lockup.svg");
    expect(images[0]?.getAttribute("alt")).toBe("QueryJudge");
    expect(images[0]?.getAttribute("width")).toBe("108");
    expect(images[0]?.getAttribute("height")).toBe("17");
    expect(images[1]?.getAttribute("src")).toBe("/logo-lockup-light.svg");
  });

  it("switches variants with the html dark class", () => {
    expect(source).toContain(":global(html:not(.dark) .brand-mark img.brand-mark__light)");
    expect(source).toContain(":global(html:not(.dark) .brand-mark img.brand-mark__dark)");
    expect(source).toContain(".brand-mark__light");
    expect(source).toContain(".brand-mark__dark");
  });

  it("hides the light artwork by default in dark mode", () => {
    expect(source).toContain(".brand-mark img.brand-mark__light");
  });
});
