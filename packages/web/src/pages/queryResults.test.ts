import { createApp, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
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
import QueriesPage from "./QueriesPage.vue";
import { useAuthStore } from "../stores/auth";

const apiMock = vi.mocked(api);

const QUERY = {
  id: "q1",
  text: "咖啡机",
  category: "家电",
  queryType: "品类词",
  frequency: 10,
  createdAt: "2026-11-01T00:00:00Z",
};
const ROUNDS = [
  { id: "r1", name: "第 1 轮" },
  { id: "r2", name: "第 2 轮" },
];
const DRILL = {
  query: { id: "q1", text: "咖啡机", category: "家电", query_type: "品类词", frequency: 10 },
  pairs: [],
};

function mockApi() {
  apiMock.mockImplementation((path: string) => {
    if (path.startsWith("/api/projects/p1/queries")) {
      return Promise.resolve({ queries: [QUERY], total: 1 });
    }
    if (path === "/api/projects/p1/rounds") {
      return Promise.resolve({ rounds: ROUNDS });
    }
    if (path === "/api/rounds/r1/queries/q1/judgments" || path === "/api/rounds/r2/queries/q1/judgments") {
      return Promise.resolve(DRILL);
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

async function mountQueries(roles: string[]) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = { id: "u1", email: "a@b.com", name: "A", roles };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/projects/:id/queries", component: QueriesPage as Component }],
  });
  await router.push("/projects/p1/queries");
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(QueriesPage);
  app.use(pinia);
  app.use(router);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return el;
}

async function clickQueryRow() {
  await vi.waitFor(() => {
    const cell = [...document.querySelectorAll(".el-table__cell")].find((c) =>
      c.textContent?.includes("咖啡机"),
    );
    expect(cell, "query row should render").toBeDefined();
  });
  const cell = [...document.querySelectorAll(".el-table__cell")].find((c) =>
    c.textContent?.includes("咖啡机"),
  )!;
  (cell.closest("tr") ?? cell).dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

describe("queries page results browsing", () => {
  it("opens the drilldown with a round switcher for PM/admin on row click", async () => {
    mockApi();
    await mountQueries(["project_manager"]);
    await clickQueryRow();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/r2/queries/q1/judgments"),
    );
    // Latest round (r2) is the default; the switcher offers both rounds.
    await vi.waitFor(() => {
      expect(document.querySelector(".el-dialog")).not.toBeNull();
      expect(document.querySelector(".drill-round-switch")).not.toBeNull();
    });

    // Switch to round 1 via the drilldown's select.
    const select = document.querySelector(".drill-round-switch .el-select__wrapper")!;
    select.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => {
      const option = [...document.querySelectorAll(".el-select-dropdown__item")].find((o) =>
        o.textContent?.includes("第 1 轮"),
      );
      expect(option, "round option should render").toBeDefined();
    });
    const option = [...document.querySelectorAll(".el-select-dropdown__item")].find((o) =>
      o.textContent?.includes("第 1 轮"),
    )!;
    option.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/r1/queries/q1/judgments"),
    );
  });

  it("does not open results for raters", async () => {
    mockApi();
    await mountQueries(["rater"]);
    await clickQueryRow();

    // Give any (unexpected) async work a chance to run, then assert nothing happened.
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelector(".el-dialog")).toBeNull();
    expect(
      apiMock.mock.calls.some(([path]) => String(path).includes("/judgments")),
    ).toBe(false);
  });
});
