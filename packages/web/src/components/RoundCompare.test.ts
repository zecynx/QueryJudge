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
});
