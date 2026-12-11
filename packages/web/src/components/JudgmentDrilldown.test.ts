import { createApp, type Component } from "vue";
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
import JudgmentDrilldown from "./JudgmentDrilldown.vue";

const apiMock = vi.mocked(api);

const DRILL = {
  query: {
    id: "q1",
    text: "咖啡机",
    category: "家电",
    query_type: "品类词",
    frequency: 10,
  },
  pairs: [
    {
      pair_id: "pair-1",
      rank: 1,
      product: {
        product_id: "sku-1",
        title: "全自动咖啡机",
        category: "家电",
        image_url: null,
        price: "899",
        attrs: null,
      },
      final_grade: 3,
      final_source: "human_agreed" as const,
      judgments: [
        {
          source: "human",
          grade: 3,
          reason: "高度相关",
          judge_name: "标注员 A",
          created_at: "2026-12-01T00:00:00.000Z",
        },
      ],
      resample: null,
    },
  ],
};

async function mountDrilldown(): Promise<void> {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(JudgmentDrilldown as Component, {
    roundId: "r1",
    queryId: "q1",
    roundName: "第 1 轮",
  });
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

describe("judgment drilldown", () => {
  it("shows the load error, retries, and renders the empty-pair copy", async () => {
    let calls = 0;
    apiMock.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("offline"));
      return Promise.resolve({ ...DRILL, pairs: [] });
    });
    await mountDrilldown();

    await vi.waitFor(() => expect(document.body.textContent).toContain("判定明细加载失败"));

    const retry = document.body.querySelector<HTMLButtonElement>(".error-state button");
    expect(retry, "error state should offer retry").not.toBeNull();
    retry!.click();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(document.body.textContent).toContain("咖啡机"));
    expect(document.body.textContent).toContain("该查询在本轮暂无商品结果");
  });

  it("renders the final grade source label and round name", async () => {
    apiMock.mockResolvedValue(DRILL);
    await mountDrilldown();

    await vi.waitFor(() => expect(document.body.textContent).toContain("全自动咖啡机"));
    expect(document.body.textContent).toContain("第 1 轮");
    expect(document.body.textContent).toContain("双评一致");
    expect(document.body.textContent).toContain("完全满足");
  });

  it("names the dialog from its custom header title", async () => {
    apiMock.mockResolvedValue(DRILL);
    await mountDrilldown();

    const dialog = await vi.waitFor(() => {
      const node = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(node).not.toBeNull();
      return node!;
    });
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    const title = document.getElementById(labelledBy!);
    expect(title?.textContent).toBe("判定钻取");
    expect(title?.classList.contains("drill-title")).toBe(true);
  });
});
