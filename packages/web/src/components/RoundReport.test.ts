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

import { api } from "../api/client";
import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import RoundReport from "./RoundReport.vue";

const apiMock = vi.mocked(api);

const METRICS = {
  round_id: "r1",
  status: "rating",
  graded_pairs: 6,
  total_pairs: 10,
  ks: [5, 10, 20],
  gain: "exp",
  weight: "frequency",
  relevance_threshold: 2,
  overall: {
    ndcg: { "5": 0.5, "10": 0.8123, "20": 0.7 },
    precision: { "5": 0.2, "10": 0.3456, "20": 0.3 },
    mrr: { "5": 0.1, "10": 0.2345, "20": 0.2 },
  },
  by_category: {
    家电: { queries: 4, ndcg: { "10": 0.81, "20": 0.7 } },
    数码: { queries: 2, ndcg: { "10": 0.6, "20": 0.5 } },
  },
  by_query_type: {
    品类词: { queries: 3, ndcg: { "10": 0.9, "20": 0.8 } },
  },
  coverage: {
    reused: 1,
    human_agreed: 2,
    human_llm: 1,
    llm: 2,
    arbitration: 0,
    resample_overturns: 1,
  },
};

async function mountReport(): Promise<HTMLElement> {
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
  const app = createApp(RoundReport as Component, { roundId: "r1" });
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

async function openSelect(wrapper: HTMLElement, label: string): Promise<void> {
  wrapper.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await vi.waitFor(() => {
    const options = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")];
    expect(options.some((option) => option.textContent?.trim() === label)).toBe(true);
  });
  const option = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")].find(
    (item) => item.textContent?.trim() === label,
  );
  option!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

describe("round metrics report", () => {
  it("renders overall metric tiles, coverage, partial copy, and drill tables", async () => {
    apiMock.mockResolvedValue(METRICS);
    const el = await mountReport();

    await vi.waitFor(() => expect(el.textContent).toContain("NDCG@10"));

    expect(metricTile("NDCG@10")?.textContent).toContain("0.8123");
    expect(metricTile("Precision@10")?.textContent).toContain("0.3456");
    expect(metricTile("MRR@10")?.textContent).toContain("0.2345");
    expect(el.textContent).toContain("按已定稿 6/10 对计算");
    expect(el.textContent).toContain("定稿来源覆盖");
    expect(el.textContent).toContain("抽样重评翻案 1 对");
    expect(el.textContent).toContain("家电");
    expect(el.textContent).toContain("品类词");
    expect(el.querySelectorAll(".data-table")).toHaveLength(2);
  });

  it("re-fetches on gain/weight changes while k only re-reads local values", async () => {
    apiMock.mockResolvedValue(METRICS);
    await mountReport();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));

    await openSelect(
      document.querySelector<HTMLElement>(".report-select--gain .el-select__wrapper")!,
      "线性增益",
    );
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/r1/metrics?gain=linear&weight=frequency"),
    );

    await openSelect(
      document.querySelector<HTMLElement>(".report-select--weight .el-select__wrapper")!,
      "不加权",
    );
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/r1/metrics?gain=linear&weight=none"),
    );

    const callsBeforeK = apiMock.mock.calls.length;
    await openSelect(
      document.querySelector<HTMLElement>(".report-select--k .el-select__wrapper")!,
      "20",
    );
    await nextTick();
    await nextTick();

    expect(apiMock.mock.calls.length).toBe(callsBeforeK);
    expect(metricTile("NDCG@20")?.textContent).toContain("0.7000");
    expect(metricTile("Precision@20")?.textContent).toContain("0.3000");
    expect(metricTile("MRR@20")?.textContent).toContain("0.2000");
  });

  it("shows the load error and retries against the same metrics endpoint", async () => {
    let calls = 0;
    apiMock.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("offline"));
      return Promise.resolve(METRICS);
    });
    const el = await mountReport();

    await vi.waitFor(() => expect(el.textContent).toContain("指标报表加载失败"));

    const retry = el.querySelector<HTMLButtonElement>(".error-state button");
    expect(retry, "error state should offer retry").not.toBeNull();
    retry!.click();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(el.textContent).toContain("NDCG@10"));
    expect(el.textContent).not.toContain("指标报表加载失败");
  });
});
