import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import HeroBoard from "./HeroBoard.vue";
import ResultsShowcase from "./ResultsShowcase.vue";

function mount(component: Component): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("landing concept visuals", () => {
  it("hero board walks one query through AI grading and human review", () => {
    const el = mount(HeroBoard as Component);

    expect(el.textContent).toContain("无线降噪耳机");
    expect(el.textContent).toContain("头戴式无线降噪耳机");
    expect(el.textContent).toContain("入耳式无线降噪耳机");
    expect(el.textContent).toContain("耳机替换耳罩");
    const grades = [...el.querySelectorAll<HTMLElement>(".hb-grade")].map((badge) =>
      badge.textContent?.trim(),
    );
    expect(grades).toEqual(["3", "2", "1", "0"]);
    expect(el.textContent).toContain("人工复核");
    expect(el.textContent).toContain("NDCG@10");
    expect(el.textContent).toContain("示例数据");
  });

  it("results showcase compares two rounds per keyword", () => {
    const el = mount(ResultsShowcase as Component);

    expect(el.textContent).toContain("NDCG@10");
    expect(el.textContent).toContain("Precision@10");
    expect(el.textContent).toContain("MRR");
    expect(el.textContent).toContain("第 1 轮");
    expect(el.textContent).toContain("第 2 轮");
    for (const query of ["无线降噪耳机", "入耳式降噪耳机", "适合小耳道的无线耳机"]) {
      expect(el.textContent).toContain(query);
    }
    expect(el.textContent).toContain("+7.5%");
    expect(el.textContent).toContain("示例数据");
  });

  it("both visuals avoid internal workflow jargon", () => {
    const copy = mount(HeroBoard as Component).textContent ?? "";
    const results = mount(ResultsShowcase as Component).textContent ?? "";
    for (const banned of ["定稿", "升级", "兜底"]) {
      expect(copy).not.toContain(banned);
      expect(results).not.toContain(banned);
    }
  });
});
