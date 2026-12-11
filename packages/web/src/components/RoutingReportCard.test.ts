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

import { ApiError, api } from "../api/client";
import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import RoutingReportCard from "./RoutingReportCard.vue";

const apiMock = vi.mocked(api);

const ROUTING = {
  mode: "llm_cascade",
  total_pairs: 10,
  single_vote: 6,
  two_vote: 3,
  escalated: 4,
  triggers: { confidence: 2, slice: 1, audit: 1 },
  second_vote_agreement_rate: 0.75,
  audit_disagreement_rate: 0.1,
  secondary_unavailable: 2,
  token_savings: 0.4,
};

async function mountCard(): Promise<HTMLElement> {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = {
    id: "pm1",
    email: "pm@example.com",
    name: "PM",
    roles: ["project_manager"],
  };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(RoutingReportCard as Component, { roundId: "r1" });
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return el;
}

function metricTile(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(".metric-tile")].find(
    (tile) => tile.querySelector(".metric-tile__label")?.textContent?.trim() === label,
  );
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

describe("routing report card", () => {
  it("renders routing metrics, trigger shares, votes, and the fallback warning", async () => {
    apiMock.mockResolvedValue(ROUTING);
    const el = await mountCard();

    await vi.waitFor(() => expect(el.textContent).toContain("路由报表"));

    expect(metricTile("触发率")?.textContent).toContain("40.0%");
    expect(metricTile("第二票一致率")?.textContent).toContain("75.0%");
    expect(metricTile("审计流分歧率")?.textContent).toContain("10.0%");
    expect(metricTile("Token 节省")?.textContent).toContain("40.0%");
    expect(el.textContent).toContain("已升级复评 4 / 10 对");
    expect(el.textContent).toContain("触发器分布");
    expect(el.textContent).toContain("重点类目 / 新类目");
    expect(el.textContent).toContain("单票终判 6 对");
    expect(el.textContent).toContain("双票终判 3 对");
    expect(el.textContent).toContain("兜底模型不可用，2 对降级为单票终判");
  });

  it("stays hidden for non-cascade rounds", async () => {
    apiMock.mockRejectedValue(new ApiError(404, "not_cascade_round"));
    const el = await mountCard();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
    expect(el.querySelector(".routing-card")).toBeNull();
    expect(el.textContent).not.toContain("路由报表加载失败");
  });

  it("shows the load error and retries", async () => {
    let calls = 0;
    apiMock.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("offline"));
      return Promise.resolve(ROUTING);
    });
    const el = await mountCard();

    await vi.waitFor(() => expect(el.textContent).toContain("路由报表加载失败"));

    const retry = el.querySelector<HTMLButtonElement>(".error-state button");
    expect(retry, "error state should offer retry").not.toBeNull();
    retry!.click();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(el.textContent).toContain("触发器分布"));
    expect(el.textContent).not.toContain("路由报表加载失败");
  });
});
