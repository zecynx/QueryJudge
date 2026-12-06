import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import LandingIcon from "./LandingIcon.vue";
import { LANDING_ICON_NAMES, type LandingIconName } from "./landing-icons";

function mount(name: LandingIconName): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(LandingIcon as Component, { name });
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("landing icon set", () => {
  it("renders a decorative 24px svg with content for every icon", () => {
    for (const name of LANDING_ICON_NAMES) {
      const el = mount(name);
      const svg = el.querySelector("svg");
      expect(svg, name).not.toBeNull();
      expect(svg?.getAttribute("viewBox"), name).toBe("0 0 24 24");
      expect(svg?.getAttribute("aria-hidden"), name).toBe("true");
      expect(svg?.children.length, name).toBeGreaterThan(0);
    }
  });
});
