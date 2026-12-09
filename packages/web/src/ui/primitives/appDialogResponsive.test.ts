import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApp, h, nextTick } from "vue";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockViewport, restoreViewport } from "../../test/viewport";
import AppDialog from "./AppDialog.vue";

function mountDialog(update = vi.fn()) {
  const el = document.createElement("div"); document.body.appendChild(el);
  const app = createApp({ render: () => h(AppDialog, { modelValue: true, title: "T", width: "680px", "onUpdate:modelValue": update }, {
    default: () => h("p", "Body"),
    header: () => h("span", { class: "custom-head" }, "Head"),
    footer: () => h("span", "Foot"),
  }) });
  app.use(ElementPlus); app.mount(el);
  return { app, el };
}

afterEach(() => { document.body.innerHTML = ""; restoreViewport(); });

describe("AppDialog responsive", () => {
  it("uses a near-full-screen width on phones and the header slot", async () => {
    mockViewport(375);
    const { app } = mountDialog();
    await nextTick();
    const dialog = document.querySelector<HTMLElement>(".el-dialog")!;
    expect(dialog.className).toContain("app-dialog--phone");
    expect(dialog.getAttribute("style")).toContain("calc(100vw - 16px)");
    expect(document.querySelector(".custom-head")).not.toBeNull();
    expect(document.querySelector(".el-dialog__title")).toBeNull();
    app.unmount();
  });

  it("caps the configured width on desktop", async () => {
    mockViewport(1440);
    const { app } = mountDialog();
    await nextTick();
    expect(document.querySelector(".el-dialog")!.getAttribute("style")).toContain("min(680px, calc(100vw - 32px))");
    app.unmount();
  });

  it("keeps an accessible name when no header slot is provided", async () => {
    mockViewport(1440);
    const el = document.createElement("div"); document.body.appendChild(el);
    const app = createApp({ render: () => h(AppDialog, { modelValue: true, title: "Delete query" }) });
    app.use(ElementPlus); app.mount(el);
    await nextTick();

    const dialogRoot = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const labelledBy = dialogRoot.getAttribute("aria-labelledby");
    const accessibleName =
      dialogRoot.getAttribute("aria-label") ??
      (labelledBy ? document.getElementById(labelledBy)?.textContent?.trim() : null);
    expect(accessibleName).toBe("Delete query");

    const title = document.querySelector<HTMLElement>(".el-dialog__title");
    expect(title?.textContent).toBe("Delete query");
    expect(title?.getAttribute("id")).toBeTruthy();
    expect(title?.getAttribute("role")).toBe("heading");
    expect(title?.getAttribute("aria-level")).toBe("2");
    app.unmount();
  });

  it("forwards titleId and titleClass to a custom header slot", async () => {
    mockViewport(1440);
    const el = document.createElement("div"); document.body.appendChild(el);
    const app = createApp({ render: () => h(AppDialog, { modelValue: true, title: "" }, {
      header: ({ titleId, titleClass }: { titleId: string; titleClass: string }) =>
        h("span", { id: titleId, class: [titleClass, "custom-head"] }, "Head"),
    }) });
    app.use(ElementPlus); app.mount(el);
    await nextTick();

    const dialogRoot = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const labelledBy = dialogRoot.getAttribute("aria-labelledby")!;
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy)?.textContent).toBe("Head");
    expect(document.querySelector(".custom-head")?.className).toContain("el-dialog__title");
    app.unmount();
  });

  it("re-emits close as update:modelValue(false)", async () => {
    mockViewport(1440);
    const update = vi.fn();
    const { app } = mountDialog(update);
    await nextTick();
    document.querySelector<HTMLElement>(".el-dialog__headerbtn")!.click();
    await nextTick();
    expect(update).toHaveBeenCalledWith(false);
    app.unmount();
  });

  it("forwards before-close attrs to ElDialog", async () => {
    mockViewport(1440);
    const update = vi.fn();
    const beforeClose = vi.fn((done: () => void) => done());
    const el = document.createElement("div"); document.body.appendChild(el);
    const app = createApp({ render: () => h(AppDialog, {
      modelValue: true,
      title: "T",
      "onUpdate:modelValue": update,
      beforeClose,
    }) });
    app.use(ElementPlus); app.mount(el);
    await nextTick();

    document.querySelector<HTMLElement>(".el-dialog__headerbtn")!.click();
    await vi.waitFor(() => expect(beforeClose).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(false);
    app.unmount();
  });
});

describe("AppDialog teleported styles", () => {
  it("keeps the dialog panel rules in a non-scoped style block", () => {
    const source = readFileSync(resolve(process.cwd(), "src/ui/primitives/AppDialog.vue"), "utf8");
    // el-dialog teleports its panel, so the parent scope id never lands on it.
    expect(source).toMatch(/<style>\s*\.app-dialog/m);
    expect(source).not.toContain("<style scoped");
    expect(source).not.toContain(":deep(");
    expect(source).toContain(".app-dialog--phone .el-dialog__body");
    expect(source).toContain(".app-dialog .el-dialog__header");
    expect(source).toContain(".app-dialog .el-dialog__body");
    expect(source).toContain(".app-dialog .el-dialog__footer");
  });
});
