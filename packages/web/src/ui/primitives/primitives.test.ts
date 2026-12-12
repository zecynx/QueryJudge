import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import ElementPlus from "element-plus";
import { createApp, h, nextTick, type App as VueApp, type Component } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AppButton,
  AppDialog,
  AppInput,
  AppProgress,
  AppSkeleton,
  AppSelect,
  AppTabs,
  AppTag,
} from "../index";
import appProgressSource from "./AppProgress.vue?raw";

const mounted: VueApp[] = [];

function mount(
  component: Component,
  props: Record<string, unknown> = {},
  slots?: Record<string, () => string>,
): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp({ render: () => h(component, props, slots) });
  app.use(ElementPlus);
  app.mount(el);
  mounted.push(app);
  return el;
}

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("AppButton", () => {
  it("renders the primary root class and emits click", async () => {
    const onClick = vi.fn();
    const el = mount(AppButton, { variant: "primary", onClick });
    await nextTick();

    const button = el.querySelector("button");
    expect(button).not.toBeNull();
    expect(button?.classList.contains("app-button")).toBe(true);
    expect(button?.classList.contains("app-button--primary")).toBe(true);

    button?.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not emit click while disabled", async () => {
    const onClick = vi.fn();
    const el = mount(AppButton, { variant: "primary", disabled: true, onClick });
    await nextTick();

    el.querySelector("button")?.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("renders a persistent danger-ghost row action", async () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/ui/primitives/AppButton.vue"),
      "utf8",
    );
    const el = mount(AppButton, { variant: "danger-ghost" });
    await nextTick();

    const button = el.querySelector("button");
    expect(button?.classList.contains("app-button--danger-ghost")).toBe(true);
    expect(button?.classList.contains("el-button--danger")).toBe(false);
    expect(source).toContain(".app-button--danger-ghost");
    expect(source).toContain("--el-button-text-color: var(--danger-on-tint)");
  });
});

describe("AppTag", () => {
  it("renders the warning tone class", async () => {
    const el = mount(AppTag, { tone: "warning" });
    await nextTick();

    const tag = el.querySelector(".app-tag");
    expect(tag).not.toBeNull();
    expect(tag?.classList.contains("app-tag--warning")).toBe(true);
  });
});

describe("AppDialog", () => {
  it("renders the title and emits false when closed", async () => {
    const onUpdate = vi.fn();
    const el = mount(
      AppDialog,
      { modelValue: true, title: "确认删除", "onUpdate:modelValue": onUpdate },
      { default: () => "dialog body", footer: () => "dialog footer" },
    );
    await nextTick();

    expect(el.querySelector(".app-dialog")).not.toBeNull();
    expect(document.body.textContent).toContain("确认删除");
    expect(document.body.textContent).toContain("dialog body");
    expect(document.body.textContent).toContain("dialog footer");

    const close = document.body.querySelector<HTMLButtonElement>(".el-dialog__headerbtn");
    expect(close).not.toBeNull();
    close?.click();
    await nextTick();

    expect(onUpdate).toHaveBeenCalledWith(false);
  });
});

describe("AppTabs", () => {
  it("emits the key of the clicked tab", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppTabs, {
      modelValue: "a",
      items: [
        { key: "a", label: "Alpha" },
        { key: "b", label: "Beta" },
      ],
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    const tabs = el.querySelectorAll<HTMLElement>(".el-tabs__item");
    expect(tabs).toHaveLength(2);
    tabs[1]?.click();
    await nextTick();

    expect(onUpdate).toHaveBeenCalledWith("b");
  });
});

describe("AppInput", () => {
  it("emits typed text as update:modelValue", async () => {
    const onUpdate = vi.fn();
    const el = mount(AppInput, {
      modelValue: "",
      placeholder: "搜索",
      "onUpdate:modelValue": onUpdate,
    });
    await nextTick();

    expect(el.querySelector(".app-input")).not.toBeNull();
    const input = el.querySelector("input");
    expect(input).not.toBeNull();
    expect(input?.placeholder).toBe("搜索");

    if (input) {
      input.value = "hello";
      input.dispatchEvent(new Event("input"));
    }
    await nextTick();

    expect(onUpdate).toHaveBeenCalledWith("hello");
  });
});

describe("AppSelect", () => {
  it("renders the selected option label", async () => {
    const el = mount(AppSelect, {
      modelValue: "b",
      options: [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
      placeholder: "请选择",
    });
    await nextTick();

    expect(el.querySelector(".app-select")).not.toBeNull();
    expect(el.textContent).toContain("Beta");
  });

  it("exposes the provided accessible name on the combobox input", async () => {
    const el = mount(AppSelect, {
      modelValue: "",
      options: [{ value: "a", label: "Alpha" }],
      ariaLabel: "轮次筛选",
    });
    await nextTick();

    const combobox = el.querySelector('input[role="combobox"]');
    expect(combobox).not.toBeNull();
    expect(combobox?.getAttribute("aria-label")).toBe("轮次筛选");
  });
});

describe("AppProgress", () => {
  it("clamps the value and renders the label", async () => {
    const el = mount(AppProgress, { value: 140, showLabel: true });
    await nextTick();

    expect(el.querySelector(".app-progress")).not.toBeNull();
    expect(el.textContent).toContain("100%");
  });

  it("gives the progressbar an accessible name", async () => {
    const el = mount(AppProgress, { value: 42, label: "焦点轮次进度" });
    await nextTick();

    const progressbar = el.querySelector('[role="progressbar"]');
    expect(progressbar).not.toBeNull();
    expect(progressbar?.getAttribute("aria-label")).toBe("焦点轮次进度");
  });
});

describe("AppProgress corners", () => {
  it("uses the shared full radius for the track and fill", () => {
    // Vitest does not process SFC styles, so happy-dom cannot compute this
    // scoped :deep rule. Assert the component contract at the source level.
    const roundedRule =
      /\.app-progress\s*:deep\(\.el-progress-bar__outer\),\s*\.app-progress\s*:deep\(\.el-progress-bar__inner\)\s*\{\s*border-radius:\s*var\(--radius-full\);?\s*\}/;

    expect(appProgressSource).toMatch(roundedRule);
  });
});

describe("AppSkeleton", () => {
  it("renders the requested number of rows", async () => {
    const el = mount(AppSkeleton, { rows: 2, height: 10 });
    await nextTick();

    expect(el.querySelector(".app-skeleton")).not.toBeNull();
    const rows = el.querySelectorAll<HTMLElement>(".app-skeleton__row");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.style.height).toBe("10px");
  });
});
