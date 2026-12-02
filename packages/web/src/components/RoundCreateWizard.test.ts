import { createApp, nextTick, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ElementPlus from "element-plus";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly code: string,
    ) {
      super(code);
      this.name = "ApiError";
    }
  },
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import RoundCreateWizard from "./RoundCreateWizard.vue";

const apiMock = vi.mocked(api);

function mockApi() {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/search-sources") {
      return Promise.resolve({ items: [{ id: "ss1", name: "演示 ES" }] });
    }
    if (path === "/api/projects/p1/query-sets") {
      return Promise.resolve({
        sets: [{ id: "qs1", name: "核心基准集", member_count: 13 }],
      });
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

function mountWizard() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(RoundCreateWizard as Component, {
    modelValue: true,
    projectId: "p1",
  });
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
}

function dlg(): HTMLElement {
  const dialog = document.querySelector(".el-dialog");
  if (!dialog) throw new Error("wizard dialog not rendered");
  return dialog as HTMLElement;
}

function fillName(name: string) {
  const input = dlg().querySelector("input:not([type=radio])") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, name);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function pickSourceMode(label: string) {
  const radio = [...dlg().querySelectorAll(".el-radio-button")].find((e) =>
    e.textContent?.includes(label),
  ) as HTMLElement;
  radio.click();
  await nextTick();
}

async function clickNext() {
  const button = [...dlg().querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "下一步",
  ) as HTMLButtonElement;
  button.click();
  await nextTick();
}

function formLabels(): string[] {
  return [...dlg().querySelectorAll(".el-form-item__label")].map(
    (e) => e.textContent?.trim() ?? "",
  );
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

describe("round create wizard query set binding", () => {
  it("shows the query set selector in search mode before a source is picked", async () => {
    mockApi();
    mountWizard();
    await nextTick();

    fillName("基准轮");
    await pickSourceMode("搜索源抓取");
    await clickNext();

    // Step 1 (search mode): sources loaded, no source selected yet.
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/search-sources"));
    await vi.waitFor(() => expect(formLabels()).toContain("搜索源"));

    expect(formLabels()).toContain(i18n.global.t("page.projectDetail.roundWizard.querySetLabel"));
  });

  it("hints in file mode that query set binding requires search mode", async () => {
    mockApi();
    mountWizard();
    await nextTick();

    const hint = i18n.global.t("page.projectDetail.roundWizard.querySetFileModeHint");
    // Default mode is file upload: the hint explains where query set binding lives.
    expect(dlg().textContent).toContain(hint);

    // Switching to search mode removes the hint (the selector itself appears at step 1).
    await pickSourceMode("搜索源抓取");
    expect(dlg().textContent).not.toContain(hint);
  });
});
