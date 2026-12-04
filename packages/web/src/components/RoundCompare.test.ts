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

import { api } from "../api/client";
import { i18n } from "../i18n";
import RoundCompare from "./RoundCompare.vue";
import { useAuthStore } from "../stores/auth";

const apiMock = vi.mocked(api);

const COMPARE = {
  a: { round_id: "r1", name: "第 1 轮", overall_ndcg_at_k: 0.9 },
  b: { round_id: "r2", name: "第 2 轮", overall_ndcg_at_k: 0.8 },
  k: 10,
  shared_queries: 1,
  per_query: [{ query_id: "q1", query_text: "咖啡机", a: 0.9, b: 0.8, delta: -0.1 }],
};

function mockApi() {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/rounds") {
      return Promise.resolve({
        rounds: [
          { id: "r1", name: "第 1 轮", status: "done" },
          { id: "r2", name: "第 2 轮", status: "done" },
        ],
      });
    }
    if (path === "/api/rounds/r1/compare/r2?k=10") {
      return Promise.resolve(COMPARE);
    }
    if (path === "/api/rounds/r1/compare/r2?k=5") {
      return Promise.resolve({ ...COMPARE, k: 5 });
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

async function mountCompare() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = { id: "u1", email: "a@b.com", name: "A", roles: ["project_manager"] };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(RoundCompare as Component, {
    roundId: "r1",
    projectId: "p1",
  });
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return el;
}

async function chooseOption(wrapperSelector: string, label: string): Promise<void> {
  document
    .querySelector<HTMLElement>(wrapperSelector)
    ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await vi.waitFor(() => {
    const option = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")].find(
      (item) => item.textContent?.trim() === label,
    );
    expect(option, `option "${label}" should render`).toBeDefined();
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

describe("round compare panel", () => {
  it("renders overall NDCG after selecting another round", async () => {
    mockApi();
    await mountCompare();

    // Wait for the sibling-round list, then pick round 2.
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/rounds"));
    document
      .querySelector(".compare-select .el-select__wrapper")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => {
      const option = [...document.querySelectorAll(".el-select-dropdown__item")].find((o) =>
        o.textContent?.includes("第 2 轮"),
      );
      expect(option, "round option should render").toBeDefined();
    });
    [...document.querySelectorAll(".el-select-dropdown__item")]
      .find((o) => o.textContent?.includes("第 2 轮"))!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));

    // The overall cards must render (the vue-i18n "@" parse error used to
    // kill this render with a SyntaxError).
    await vi.waitFor(() => {
      const overall = document.querySelector(".compare-overall");
      expect(overall, "overall NDCG cards should render").not.toBeNull();
      expect(overall!.textContent).toContain("0.9000");
      expect(overall!.textContent).toContain("0.8000");
    });
  });

  it("shows the empty state when the project has no sibling rounds", async () => {
    apiMock.mockResolvedValue({
      rounds: [{ id: "r1", name: "第 1 轮", status: "done" }],
    });
    await mountCompare();

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("本项目暂无其他轮次可对比"),
    );
    expect(document.querySelector(".empty-state")).not.toBeNull();
  });

  it("shows the sibling-round load error and retries", async () => {
    let calls = 0;
    apiMock.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("offline"));
      return Promise.resolve({
        rounds: [
          { id: "r1", name: "第 1 轮", status: "done" },
          { id: "r2", name: "第 2 轮", status: "done" },
        ],
      });
    });
    await mountCompare();

    await vi.waitFor(() => expect(document.body.textContent).toContain("轮次列表加载失败"));

    const retry = document.body.querySelector<HTMLButtonElement>(".error-state button");
    expect(retry, "error state should offer retry").not.toBeNull();
    retry!.click();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(document.querySelector(".compare-select")).not.toBeNull());
    expect(document.body.textContent).not.toContain("轮次列表加载失败");
  });

  it("reloads the comparison when the k selector changes", async () => {
    mockApi();
    await mountCompare();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/rounds"));
    await chooseOption(".compare-select .el-select__wrapper", "第 2 轮 · 已完成");
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/r1/compare/r2?k=10"),
    );

    await chooseOption(".compare-k-select .el-select__wrapper", "5");
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/r1/compare/r2?k=5"),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain("NDCG@5"));
  });

  it("opens the judgment drilldown from a comparison row", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/rounds") {
        return Promise.resolve({
          rounds: [
            { id: "r1", name: "第 1 轮", status: "done" },
            { id: "r2", name: "第 2 轮", status: "done" },
          ],
        });
      }
      if (path === "/api/rounds/r1/compare/r2?k=10") return Promise.resolve(COMPARE);
      if (path === "/api/rounds/r1/queries/q1/judgments") {
        return Promise.resolve({
          query: { id: "q1", text: "咖啡机", category: null, query_type: null, frequency: null },
          pairs: [],
        });
      }
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });
    await mountCompare();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/rounds"));
    await chooseOption(".compare-select .el-select__wrapper", "第 2 轮 · 已完成");
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/r1/compare/r2?k=10"),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain("咖啡机"));

    const drill = [...document.querySelectorAll<HTMLButtonElement>(".data-table .el-table__row button")].find(
      (button) => button.textContent?.trim() === "A 轮明细",
    );
    expect(drill, "row drill action should render").not.toBeNull();
    drill!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/r1/queries/q1/judgments"),
    );
    await vi.waitFor(() => expect(document.body.textContent).toContain("判定钻取"));
  });
});
