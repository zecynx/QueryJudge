import { createApp, type Component, nextTick } from "vue";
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
  useRoute: () => ({ params: { id: "p1", roundId: "r1" }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import RoundDetailPage from "./RoundDetailPage.vue";

const apiMock = vi.mocked(api);

const PROGRESS = {
  status: "rating",
  project_id: "p1",
  total: 10,
  pending: 1,
  rating: 2,
  arbitration: 1,
  invalidated: 0,
  finalized: 6,
  percent: 60,
  reuse: { reused: 1, fresh_judged: 5, invalidated_pending: 0 },
  fetch: null,
  llm: null,
};

const METRICS = {
  round_id: "r1",
  status: "rating",
  graded_pairs: 6,
  total_pairs: 10,
  coverage: {
    reused: 1,
    human_agreed: 1,
    human_llm: 1,
    llm: 2,
    arbitration: 1,
    resample_overturns: 0,
  },
};

const ROUTING = {
  mode: "llm_cascade",
  total_pairs: 10,
  single_vote: 6,
  two_vote: 3,
  escalated: 4,
  triggers: { confidence: 2, slice: 1, audit: 1 },
  second_vote_agreement_rate: 0.75,
  audit_disagreement_rate: 0.1,
  secondary_unavailable: 0,
  token_savings: 0.4,
};

const ROUNDS = [
  {
    id: "r1",
    name: "第 1 轮",
    status: "rating",
    createdAt: "2026-12-01T00:00:00.000Z",
    pairCounts: { pending: 1, rating: 2, arbitration: 1, invalidated: 0, finalized: 6 },
    judging: { mode: "llm_cascade", llm_config_ids: ["c1", "c2"] },
  },
];

const QC = {
  totalJudged: 4,
  agreed: 3,
  agreementRate: 0.75,
  kappa: 0.62,
  kappaThresholdBreached: false,
  golden: { served: 4, correct: 3, accuracy: 0.75 },
  suspendedRaters: [],
  alerts: [],
  llmBreakerEvents: [],
};

function mockApi(options: { metricsFails?: boolean } = {}): void {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/rounds/r1/progress") {
      return Promise.resolve(PROGRESS);
    }
    if (path === "/api/rounds/r1/metrics") {
      return options.metricsFails
        ? Promise.reject(new Error("metrics unavailable"))
        : Promise.resolve(METRICS);
    }
    if (path === "/api/rounds/r1/qc") {
      return Promise.resolve(QC);
    }
    if (path === "/api/rounds/r1/routing-report") {
      return Promise.resolve(ROUTING);
    }
    if (path === "/api/projects/p1/rounds") {
      return Promise.resolve({ rounds: ROUNDS });
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

function metricTile(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(".metric-tile")].find(
    (tile) => tile.querySelector(".metric-tile__label")?.textContent?.trim() === label,
  );
}

function tabLabels(): string[] {
  return [...document.querySelectorAll<HTMLElement>(".el-tabs__item")].map(
    (tab) => tab.textContent?.trim() ?? "",
  );
}

function clickTab(label: string): void {
  const tab = [...document.querySelectorAll<HTMLElement>(".el-tabs__item")].find(
    (item) => item.textContent?.trim() === label,
  );
  tab?.click();
}

async function mountPage(
  roles: string[],
): Promise<{ el: HTMLElement; app: ReturnType<typeof createApp> }> {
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
  const app = createApp(RoundDetailPage as Component);
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return { el, app };
}

/** Captures the polling interval registered while a round is collecting,
 *  so tests can advance one tick without waiting three real seconds. */
function pollTick(spy: { mock: { calls: unknown[][] } }): () => void {
  const calls = spy.mock.calls as unknown[][];
  const handler = calls[0]?.[0];
  if (typeof handler !== "function") {
    throw new Error("polling interval was not registered");
  }
  return handler as () => void;
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

describe("round detail workbench", () => {
  it("renders the overview tabs and AI KPIs for a PM", async () => {
    mockApi();
    await mountPage(["project_manager"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("AI 独立定稿"));
    expect(tabLabels()).toEqual(["概览", "质量", "指标", "路由"]);
    expect(metricTile("AI 独立定稿")?.textContent).toContain("2");
    expect(metricTile("AI 参与")?.textContent).toContain("3");
    expect(metricTile("人工参与")?.textContent).toContain("3");
    expect(metricTile("Token 节省")?.textContent).toContain("40.0%");
    await vi.waitFor(() => expect(document.body.textContent).toContain("AI 级联"));
  });

  it("shows the routing report after switching to the routing tab", async () => {
    mockApi();
    await mountPage(["project_manager"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("AI 独立定稿"));
    clickTab("路由");
    await nextTick();

    await vi.waitFor(() => expect(document.body.textContent).toContain("触发器分布"));
    expect(document.body.textContent).toContain("单票定稿 6 对");
  });

  it("keeps the progress hero when metrics fail", async () => {
    mockApi({ metricsFails: true });
    await mountPage(["project_manager"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("指标加载失败"));
    expect(document.body.textContent).toContain("60%");
    expect(document.body.textContent).toContain("概览");
  });

  it("hides management tabs and endpoints from a rater", async () => {
    mockApi();
    await mountPage(["rater"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("60%"));
    expect(tabLabels()).toEqual(["概览"]);
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r1/metrics");
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r1/qc");
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r1/routing-report");
    expect(apiMock).not.toHaveBeenCalledWith("/api/projects/p1/rounds");
  });

  it("reloads metrics and routing when a manager's round status changes", async () => {
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    let status = "collecting";
    let metricsCalls = 0;
    let routingCalls = 0;

    apiMock.mockImplementation((path: string) => {
      if (path === "/api/rounds/r1/progress") {
        const done = status === "rating";
        return Promise.resolve({
          ...PROGRESS,
          status,
          percent: done ? 60 : 0,
          finalized: done ? 6 : 0,
        });
      }
      if (path === "/api/rounds/r1/metrics") {
        metricsCalls += 1;
        return Promise.resolve(METRICS);
      }
      if (path === "/api/rounds/r1/routing-report") {
        routingCalls += 1;
        return Promise.resolve(ROUTING);
      }
      if (path === "/api/projects/p1/rounds") {
        return Promise.resolve({ rounds: ROUNDS });
      }
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });

    const { app } = await mountPage(["project_manager"]);
    try {
      await vi.waitFor(() => expect(document.body.textContent).toContain("抓取中"));
      expect(metricsCalls).toBe(1);
      expect(routingCalls).toBe(1);

      status = "rating";
      pollTick(intervalSpy)();

      await vi.waitFor(() => expect(metricsCalls).toBe(2));
      expect(routingCalls).toBe(2);
      await vi.waitFor(() => expect(document.body.textContent).toContain("评定中"));
    } finally {
      app.unmount();
      intervalSpy.mockRestore();
    }
  });

  it("does not reload management sections for a rater on a status change", async () => {
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    let status = "collecting";

    apiMock.mockImplementation((path: string) => {
      if (path === "/api/rounds/r1/progress") {
        return Promise.resolve({
          ...PROGRESS,
          status,
          percent: status === "rating" ? 60 : 0,
          finalized: status === "rating" ? 6 : 0,
        });
      }
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });

    const { app } = await mountPage(["rater"]);
    try {
      await vi.waitFor(() => expect(document.body.textContent).toContain("抓取中"));

      status = "rating";
      pollTick(intervalSpy)();
      await vi.waitFor(() => expect(document.body.textContent).toContain("评定中"));

      expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r1/metrics");
      expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r1/routing-report");
    } finally {
      app.unmount();
      intervalSpy.mockRestore();
    }
  });
});
