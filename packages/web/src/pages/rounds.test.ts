import { createApp, type Component } from "vue";
import { createPinia } from "pinia";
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
  useRoute: () => ({ params: { id: "p1" }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import RoundsPage from "./RoundsPage.vue";

const apiMock = vi.mocked(api);

const ROUND = {
  id: "r1",
  name: "第 1 轮",
  status: "rating",
  createdAt: "2026-12-01T00:00:00.000Z",
  pairCounts: { total: 10, finalized: 6 },
};

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(RoundsPage as Component);
  app.use(createPinia());
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return el;
}

beforeEach(() => {
  apiMock.mockReset();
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
