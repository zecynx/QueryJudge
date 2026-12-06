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

describe("HAI mode grid", () => {
  it("renders four cards with icons, splits, and a single default badge", () => {
    const el = mount();
    const cards = [...el.querySelectorAll<HTMLElement>(".mode-card")];

    expect(cards).toHaveLength(4);
    expect(el.querySelector(".mode-grid")).not.toBeNull();
    expect(el.querySelectorAll(".mode-default")).toHaveLength(1);
    expect(el.querySelector(".mode-index")).toBeNull();

    for (const card of cards) {
      expect(card.querySelector("svg")).not.toBeNull();
      expect(card.querySelector(".mode-split-track")).not.toBeNull();
      expect(card.textContent).toContain("适用");
    }
  });

  it("shows each mode's AI/human split", () => {
    const el = mount();
    const shares = [...el.querySelectorAll<HTMLElement>(".mode-card")].map((card) => ({
      ai: card.querySelector<HTMLElement>(".mode-split-ai")?.style.width,
      human: card.querySelector<HTMLElement>(".mode-split-human")?.style.width,
    }));

    expect(shares).toEqual([
      { ai: "95%", human: "5%" },
      { ai: "100%", human: "0%" },
      { ai: "50%", human: "50%" },
      { ai: "0%", human: "100%" },
    ]);
  });
});
