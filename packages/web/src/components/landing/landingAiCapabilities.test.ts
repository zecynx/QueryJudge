import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import AiCapabilityStack from "./AiCapabilityStack.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(AiCapabilityStack as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("AI capability stack", () => {
  it("renders three layers and five capability modules", () => {
    const el = mount();

    expect(el.querySelectorAll(".ai-layer")).toHaveLength(3);
    expect(el.querySelectorAll(".ai-module")).toHaveLength(5);
    expect(el.querySelectorAll(".ai-coming-soon")).toHaveLength(1);
    for (const title of [
      "AI 级联",
      "多模型评测员",
      "增量复用",
      "开放 API 与 MCP",
      "AI 分析报告",
    ]) {
      expect(el.textContent).toContain(title);
    }
    expect(el.textContent).toContain("接口层");
    expect(el.textContent).toContain("编排层");
    expect(el.textContent).toContain("产出层");
    expect(el.textContent).toContain("CI / 外部 Agent");
  });
});
