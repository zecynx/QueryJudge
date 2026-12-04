import { createApp, nextTick, type App as VueApp } from "vue";
import ElementPlus from "element-plus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../i18n";
import GradingPanel from "./GradingPanel.vue";

const mounted: VueApp[] = [];

function mountPanel(onSubmit = vi.fn()): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(GradingPanel, {
    taskKey: "assignment-1",
    queryText: "无线降噪耳机",
    product: {
      title: "某品牌降噪耳机",
      category: "数码",
      image_url: null,
      price: 899,
      attrs: { 颜色: "黑" },
    },
    levels: 4,
    submitting: false,
    requireReason: true,
    errorText: "",
    submitLabel: "提交",
    submittingLabel: "提交中…",
    reasonLabel: "理由",
    reasonPlaceholder: "低分必须填写理由",
    onSubmit,
  });
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  mounted.push(app);
  return el;
}

function gradeButtons(el: HTMLElement): HTMLButtonElement[] {
  return [...el.querySelectorAll<HTMLButtonElement>(".grade-scale__button")];
}

function submitButton(el: HTMLElement): HTMLButtonElement {
  const button = el.querySelector<HTMLButtonElement>(".submit-button");
  expect(button, "submit button should render").not.toBeNull();
  return button!;
}

function typeReason(el: HTMLElement, value: string): void {
  const textarea = el.querySelector<HTMLTextAreaElement>("textarea");
  expect(textarea, "reason textarea should render for a low grade").not.toBeNull();
  textarea!.value = value;
  textarea!.dispatchEvent(new Event("input"));
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("GradingPanel", () => {
  it("renders one GradeScale button per level", () => {
    const el = mountPanel();

    expect(gradeButtons(el)).toHaveLength(4);
    expect(el.textContent).toContain("无线降噪耳机");
    expect(el.textContent).toContain("某品牌降噪耳机");
  });

  it("keeps submit disabled for a low grade without a reason", async () => {
    const el = mountPanel();

    gradeButtons(el)[0]?.click();
    await nextTick();

    expect(submitButton(el).disabled).toBe(true);
  });

  it("emits the grade and reason once a required reason is filled", async () => {
    const onSubmit = vi.fn();
    const el = mountPanel(onSubmit);

    gradeButtons(el)[0]?.click();
    await nextTick();
    typeReason(el, "理由");
    await nextTick();

    const submit = submitButton(el);
    expect(submit.disabled).toBe(false);
    submit.click();
    await nextTick();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(0, "理由");
  });

  it("selects a grade with the number keys", async () => {
    const el = mountPanel();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "2" }));
    await nextTick();

    expect(gradeButtons(el)[2]?.classList.contains("is-selected")).toBe(true);
  });

  it("does not leak round, golden, resample, or AI vote wording", () => {
    const el = mountPanel();

    expect(el.textContent).not.toMatch(/轮次|round|黄金|golden|resample|AI 票/i);
  });
});
