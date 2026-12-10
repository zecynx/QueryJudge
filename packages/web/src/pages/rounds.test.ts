import { createApp, type Component } from "vue";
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

const routeState = vi.hoisted(() => ({
  params: { id: "p1" },
  query: {} as Record<string, string>,
}));
const routerMocks = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));

vi.mock("vue-router", () => ({
  useRoute: () => routeState,
  useRouter: () => routerMocks,
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import RoundsPage from "./RoundsPage.vue";

const apiMock = vi.mocked(api);

const ROUND = {
  id: "r1",
  name: "第 1 轮",
  status: "rating",
  createdAt: "2026-12-01T00:00:00.000Z",
  pairCounts: { total: 10, finalized: 6 },
  judging: { mode: "human", llm_config_ids: [] },
};

function mount(roles: string[] = ["tenant_admin"]): HTMLElement {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = {
    id: "u1",
    email: "user@example.com",
    name: "User",
    roles,
  };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(RoundsPage as Component);
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return el;
}

function hasButton(el: HTMLElement, text: string): boolean {
  return [...el.querySelectorAll("button")].some(
    (button) => button.textContent?.trim() === text,
  );
}

beforeEach(() => {
  apiMock.mockReset();
  routeState.query = {};
  routerMocks.push.mockReset();
  routerMocks.replace.mockReset();
  document.body.innerHTML = "";
});

describe("rounds load errors", () => {
  it("replaces the table with a retryable error state", async () => {
    apiMock.mockRejectedValueOnce(new Error("offline"));
    const el = mount();

    await vi.waitFor(() => expect(el.textContent).toContain("轮次列表加载失败"));
    expect(el.querySelector(".error-state")).not.toBeNull();
    expect(el.querySelector(".data-table")).toBeNull();
    expect(el.textContent).not.toContain("暂无轮次");

    apiMock.mockResolvedValueOnce({ rounds: [ROUND] });
    const retry = el.querySelector<HTMLButtonElement>(".error-state button");
    expect(retry).not.toBeNull();
    retry!.click();

    await vi.waitFor(() => expect(el.textContent).toContain("第 1 轮"));
    expect(el.querySelector(".error-state")).toBeNull();
    expect(el.querySelector(".data-table")).not.toBeNull();
    expect(apiMock).toHaveBeenLastCalledWith("/api/projects/p1/rounds");
  });
});

describe("rounds create flow", () => {
  it("hides the create action from raters", async () => {
    apiMock.mockResolvedValue({ rounds: [ROUND] });
    const el = mount(["rater"]);

    await vi.waitFor(() => expect(el.textContent).toContain("第 1 轮"));
    expect(hasButton(el, "新建评测轮次")).toBe(false);
  });

  it("opens the wizard when the create query is present", async () => {
    routeState.query = { create: "1" };
    apiMock.mockResolvedValue({ rounds: [ROUND] });
    mount();

    await vi.waitFor(() => expect(document.querySelector(".el-dialog")).not.toBeNull());
    expect(document.querySelector(".el-dialog")?.textContent).toContain("新建评测轮次");
  });

  it("shows the judging mode to managers only", async () => {
    apiMock.mockResolvedValue({ rounds: [ROUND] });
    const manager = mount(["project_manager"]);
    await vi.waitFor(() => expect(manager.textContent).toContain("第 1 轮"));
    expect(manager.textContent).toContain("模式");
    expect(manager.textContent).toContain("双人评");

    document.body.innerHTML = "";
    const rater = mount(["rater"]);
    await vi.waitFor(() => expect(rater.textContent).toContain("第 1 轮"));
    expect(rater.textContent).not.toContain("模式");
    expect(rater.textContent).not.toContain("双人评");
  });
});
