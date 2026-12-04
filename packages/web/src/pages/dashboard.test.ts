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

vi.mock("vue-router", () => ({
  useRoute: () => ({ params: { id: "p1" }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import DashboardPage from "./DashboardPage.vue";

const apiMock = vi.mocked(api);

const ROUNDS = [
  {
    id: "r1",
    name: "第 1 轮",
    status: "done",
    createdAt: "2026-11-01T00:00:00.000Z",
    pairCounts: { finalized: 10 },
    judging: { mode: "human", llm_config_ids: [] },
  },
  {
    id: "r2",
    name: "第 2 轮",
    status: "rating",
    createdAt: "2026-12-03T00:00:00.000Z",
    pairCounts: { pending: 2, rating: 3, finalized: 5 },
    judging: { mode: "llm_cascade", llm_config_ids: ["c1", "c2"] },
  },
];

const METRICS = {
  round_id: "r2",
  status: "rating",
  graded_pairs: 5,
  total_pairs: 10,
  coverage: {
    reused: 1,
    human_agreed: 1,
    human_llm: 1,
    llm: 2,
    arbitration: 0,
    resample_overturns: 0,
  },
};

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

const CONFIGS = {
  configs: [
    { id: "c1", name: "主力模型", enabled: true },
    { id: "c2", name: "兜底模型", enabled: false },
  ],
};

function mockApi(options: { metricsFails?: boolean; tokenSavings?: number | null } = {}): void {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/rounds") {
      return Promise.resolve({ rounds: ROUNDS });
    }
    if (path === "/api/rounds/r2/metrics") {
      return options.metricsFails
        ? Promise.reject(new Error("metrics unavailable"))
        : Promise.resolve(METRICS);
    }
    if (path === "/api/rounds/r2/qc") {
      return Promise.resolve(QC);
    }
    if (path === "/api/rounds/r2/routing-report") {
      return Promise.resolve({
        ...ROUTING,
        token_savings:
          options.tokenSavings === undefined ? ROUTING.token_savings : options.tokenSavings,
      });
    }
    if (path === "/api/projects/p1/llm-configs") {
      return Promise.resolve(CONFIGS);
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

function metricTile(label: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(".metric-tile")].find(
    (tile) => tile.querySelector(".metric-tile__label")?.textContent?.trim() === label,
  );
}

async function mountDashboard(roles: string[]): Promise<HTMLElement> {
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
  const app = createApp(DashboardPage as Component);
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

describe("dashboard page", () => {
  it("renders the focus round and management KPIs for a PM", async () => {
    mockApi();
    await mountDashboard(["project_manager"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("AI 独立定稿"));
    expect(document.body.textContent).toContain("第 2 轮");
    expect(document.body.textContent).toContain("AI 级联");
    expect(document.body.textContent).toContain("项目当前运行状态");
    expect(document.body.textContent).toContain("新建评测轮次");
    expect(document.body.textContent).toContain("Token 节省");
    expect(document.body.textContent).toContain("40.0%");
  });

  it("shows work entry points but no management KPIs to a rater", async () => {
    mockApi();
    await mountDashboard(["rater"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("去标注"));
    expect(document.body.textContent).toContain("第 2 轮");
    expect(document.body.textContent).toContain("焦点轮次、最近轮次与待办入口");
    expect(document.body.textContent).not.toContain("新建评测");
    expect(document.body.textContent).not.toContain("AI 独立定稿");
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/metrics");
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/qc");
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/routing-report");
  });

  it("shows a metrics section error without blanking the focus round", async () => {
    mockApi({ metricsFails: true });
    await mountDashboard(["project_manager"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("指标加载失败"));
    expect(document.body.textContent).toContain("第 2 轮");
    expect(document.body.textContent).toContain("质量信号");
  });

  it("keeps token savings visible when metrics fail but routing succeeds", async () => {
    mockApi({ metricsFails: true });
    await mountDashboard(["project_manager"]);

    await vi.waitFor(() => {
      expect(metricTile("Token 节省")?.textContent).toContain("40.0%");
    });
    expect(document.body.textContent).toContain("指标加载失败");
  });

  it("shows a dash for token savings when routing has no value", async () => {
    mockApi({ metricsFails: true, tokenSavings: null });
    await mountDashboard(["project_manager"]);

    await vi.waitFor(() => {
      expect(metricTile("Token 节省")?.textContent).toContain("—");
    });
  });

  it("offers the create-round empty state when the project has no rounds", async () => {
    apiMock.mockResolvedValue({ rounds: [] });
    await mountDashboard(["project_manager"]);

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("项目还没有评测轮次"),
    );
    expect(document.body.textContent).toContain("新建评测轮次");
  });
});
