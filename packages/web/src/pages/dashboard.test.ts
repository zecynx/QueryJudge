import { createApp, nextTick, type App, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ElementPlus from "element-plus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const routerMock = vi.hoisted(() => ({
  route: { params: { id: "p1" }, query: {} as Record<string, string> },
  push: vi.fn(),
}));

vi.mock("vue-router", async () => {
  const { reactive } = await import("vue");
  routerMock.route = reactive({ params: { id: "p1" }, query: {} });
  return {
    useRoute: () => routerMock.route,
    useRouter: () => ({ push: routerMock.push, replace: vi.fn() }),
  };
});

import { ApiError, api } from "../api/client";
import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import DashboardPage from "./DashboardPage.vue";

const apiMock = vi.mocked(api);
const mountedApps: Array<{ app: App; el: HTMLElement }> = [];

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
  {
    id: "r3",
    name: "第 3 轮 · 下一版召回",
    status: "draft",
    createdAt: "2026-12-09T00:00:00.000Z",
    pairCounts: { pending: 0, rating: 0, arbitration: 0, invalidated: 5, finalized: 95 },
    judging: { mode: "llm_cascade", llm_config_ids: ["c1", "c2"] },
  },
];

const HEALTH = {
  agreement: { rate: 0.75, agreed: 3, judged: 4 },
  llm: { pairs: 5, agreed: 4, agreementRate: 0.8, kappa: 0.7 },
  golden: { accuracy: 0.5, correct: 1, served: 2 },
  routing: {
    total: 10,
    escalated: 4,
    rate: 0.4,
    token_savings: 0.4,
    two_vote: 18,
    second_vote_agreed: 17,
    second_vote_agreement_rate: 17 / 18,
  },
};

const DASHBOARD = {
  rounds: ROUNDS,
  focus_round_id: "r2",
  health: HEALTH,
  llm_configs: [
    { id: "c1", name: "主力模型", enabled: true },
    { id: "c2", name: "兜底模型", enabled: false },
  ],
};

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
  llm: { pairs: 18, agreed: 17, agreementRate: 17 / 18, kappa: 0.81 },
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
    if (/^\/api\/projects\/p[12]\/dashboard$/.test(path)) {
      return Promise.resolve(DASHBOARD);
    }
    if (/^\/api\/projects\/p[12]\/rounds$/.test(path)) {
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

function mockApiForFocus(
  mode: "human" | "human_llm" | "llm_panel",
  health: typeof HEALTH,
  qc: typeof QC = QC,
): void {
  const round = {
    id: "rf",
    name: "焦点轮次",
    status: mode === "human_llm" ? "rating" : "done",
    createdAt: "2026-12-09T00:00:00.000Z",
    pairCounts: { finalized: 10 },
    judging: { mode, llm_config_ids: [] },
  };
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/dashboard") {
      return Promise.resolve({
        rounds: [round],
        focus_round_id: "rf",
        health,
        llm_configs: [],
      });
    }
    if (path === "/api/projects/p1/rounds") {
      return Promise.resolve({ rounds: [round] });
    }
    if (path === "/api/rounds/rf/metrics") {
      return Promise.resolve({ ...METRICS, round_id: "rf", status: round.status });
    }
    if (path === "/api/rounds/rf/qc") {
      return Promise.resolve(qc);
    }
    if (path === "/api/rounds/rf/routing-report") {
      return Promise.reject(new ApiError(404, "not_cascade_round"));
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

function metricTile(label: string, root: ParentNode = document): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>(".metric-tile")].find(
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
  mountedApps.push({ app, el });
  return el;
}

function findButton(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim().includes(text),
  );
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  apiMock.mockReset();
  routerMock.route.params.id = "p1";
  routerMock.push.mockReset();
  document.body.innerHTML = "";
});

afterEach(() => {
  for (const { app, el } of mountedApps.splice(0)) {
    app.unmount();
    el.remove();
  }
});

describe("dashboard page", () => {
  it("keeps the focus round, health signals and focus details in one module", async () => {
    mockApi();
    await mountDashboard(["project_manager"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("第 2 轮"));
    expect(document.body.textContent).toContain("健康信号与深入分析都针对这一轮");

    const focusModule = document.querySelector<HTMLElement>("#focus-module");
    const focusCard = focusModule?.querySelector<HTMLElement>(".dashboard-focus-card");
    expect(focusModule).not.toBeNull();
    expect(focusCard).not.toBeNull();
    expect(metricTile("第二票一致率", focusCard!)).toBeDefined();
    expect(metricTile("黄金题准确率", focusCard!)?.textContent).toContain("50.0%");
    const detailsToggle = findButton("查看这一轮的深入分析");
    expect(detailsToggle).toBeDefined();
    expect(detailsToggle!.getAttribute("aria-expanded")).toBe("false");

    const draftCard = document.querySelector<HTMLElement>(".dashboard-draft-card");
    expect(draftCard).not.toBeNull();
    expect(focusCard!.contains(draftCard!)).toBe(false);
    expect(
      focusCard!.compareDocumentPosition(draftCard!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const roundsSection = document.querySelector<HTMLElement>("#dashboard-rounds-section");
    expect(roundsSection).not.toBeNull();
    expect(
      draftCard!.compareDocumentPosition(roundsSection!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Detailed reports are lazy: the aggregate endpoint is the only request
    // needed for the first screen.
    expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/dashboard");
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/metrics");
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/qc");
    expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/routing-report");
    expect(document.body.textContent).not.toContain("AI 独立定稿");
  });

  it("resets focus details when the project route changes", async () => {
    mockApi();
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("查看这一轮的深入分析"));

    findButton("查看这一轮的深入分析")!.click();
    await vi.waitFor(() => expect(document.querySelector("#focus-details")).not.toBeNull());

    routerMock.route.params.id = "p2";
    await vi.waitFor(() => expect(document.querySelector("#focus-details")).toBeNull());
    expect(apiMock).toHaveBeenCalledWith("/api/projects/p2/dashboard");
    expect(document.body.textContent).not.toContain("AI 独立定稿");
  });

  it("ignores a stale dashboard response after the project changes", async () => {
    const p1 = deferred<typeof DASHBOARD>();
    const p2 = deferred<typeof DASHBOARD>();
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/dashboard") return p1.promise;
      if (path === "/api/projects/p2/dashboard") return p2.promise;
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });

    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/dashboard"));

    routerMock.route.params.id = "p2";
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/projects/p2/dashboard"));

    p2.resolve(DASHBOARD);
    await vi.waitFor(() => expect(document.body.textContent).toContain("第 2 轮"));

    p1.resolve({
      rounds: [ROUNDS[0]],
      focus_round_id: "r1",
      health: HEALTH,
      llm_configs: [],
    });
    await nextTick();
    await nextTick();

    expect(document.body.textContent).toContain("第 2 轮");
    expect(document.body.textContent).not.toContain("第 1 轮");
    expect(document.querySelector("#focus-module")).not.toBeNull();
  });

  it("keeps recent rounds and AI reviewer as independent disclosures", async () => {
    mockApi();
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("第 2 轮"));

    const roundsToggle = document.querySelector<HTMLButtonElement>(
      'button[aria-controls="dashboard-rounds"]',
    );
    const aiToggle = document.querySelector<HTMLButtonElement>(
      'button[aria-controls="dashboard-ai"]',
    );
    expect(roundsToggle).not.toBeNull();
    expect(aiToggle).not.toBeNull();
    expect(roundsToggle!.getAttribute("aria-expanded")).toBe("false");
    expect(aiToggle!.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("#dashboard-rounds")).toBeNull();
    expect(document.querySelector("#dashboard-ai")).toBeNull();

    roundsToggle!.click();
    await vi.waitFor(() => expect(document.querySelector("#dashboard-rounds")).not.toBeNull());
    expect(roundsToggle!.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("#dashboard-ai")).toBeNull();

    aiToggle!.click();
    await vi.waitFor(() => expect(document.querySelector("#dashboard-ai")).not.toBeNull());
    expect(aiToggle!.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("#dashboard-rounds")).not.toBeNull();
  });

  it("shows the newest draft card with finalized/invalidation counts and opens quality", async () => {
    mockApi();
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("最近草稿"));
    const card = document.querySelector<HTMLElement>(".dashboard-draft-card");
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("第 3 轮 · 下一版召回");
    expect(card!.textContent).toContain("已定稿 95 / 100 对");
    expect(card!.textContent).toContain("5 个失效待确认");
    findButton("继续编辑")!.click();
    expect(routerMock.push).toHaveBeenCalledWith("/projects/p1/rounds/r3?tab=quality");
  });

  it("does not show the draft card to a rater", async () => {
    mockApi();
    await mountDashboard(["rater"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("第 2 轮"));
    expect(document.querySelector(".dashboard-draft-card")).toBeNull();
  });

  it("uses human agreement for a human focus", async () => {
    mockApiForFocus(
      "human",
      {
        agreement: { rate: 0.75, agreed: 3, judged: 4 },
        llm: null,
        golden: { accuracy: 0.5, correct: 1, served: 2 },
        routing: null,
      },
      { ...QC, llm: null },
    );
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("人工双评一致率"));
    expect(metricTile("人工双评一致率")?.textContent).toContain("75.0%");
    findButton("查看这一轮的深入分析")!.click();
    await vi.waitFor(() =>
      expect(metricTile("人工双评 Kappa")).toBeDefined(),
    );
    expect(metricTile("人工双评 Kappa")?.textContent).toContain("0.62");
  });

  it("uses AI double agreement for a panel focus", async () => {
    mockApiForFocus(
      "llm_panel",
      {
        agreement: { rate: null, agreed: 0, judged: 0 },
        llm: { pairs: 20, agreed: 16, agreementRate: 0.8, kappa: 0.7 },
        golden: { accuracy: 0.5, correct: 1, served: 2 },
        routing: null,
      },
      {
        ...QC,
        totalJudged: 0,
        agreed: 0,
        agreementRate: null,
        kappa: null,
        llm: { pairs: 20, agreed: 16, agreementRate: 0.8, kappa: 0.7 },
      },
    );
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("AI 双评一致率"));
    expect(metricTile("AI 双评一致率")?.textContent).toContain("80.0%");
    findButton("查看这一轮的深入分析")!.click();
    await vi.waitFor(() => expect(metricTile("AI 双评 Kappa")).toBeDefined());
    expect(metricTile("AI 双评 Kappa")?.textContent).toContain("0.70");
  });

  it("shows sample-insufficient for a human+AI focus without human double votes", async () => {
    mockApiForFocus(
      "human_llm",
      {
        agreement: { rate: null, agreed: 0, judged: 0 },
        llm: null,
        golden: { accuracy: 0.5, correct: 1, served: 2 },
        routing: null,
      },
      { ...QC, totalJudged: 0, agreed: 0, agreementRate: null, kappa: null, llm: null },
    );
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("人工双评一致率"));
    expect(metricTile("人工双评一致率")?.textContent).toContain("样本不足");
  });

  it("loads the detailed reports only when the manager expands the advanced area", async () => {
    mockApi();
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("查看这一轮的深入分析"));

    findButton("查看这一轮的深入分析")!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain("AI 独立定稿"));
    expect(findButton("查看这一轮的深入分析")!.getAttribute("aria-expanded")).toBe("true");
    expect(apiMock).toHaveBeenCalledWith("/api/rounds/r2/metrics");
    expect(apiMock).toHaveBeenCalledWith("/api/rounds/r2/qc");
    expect(apiMock).toHaveBeenCalledWith("/api/rounds/r2/routing-report");
    expect(document.body.textContent).toContain("质量信号");
    expect(document.body.textContent).toContain("路由信号");
    const details = document.querySelector("#focus-details")!;
    expect(metricTile("第二票一致率", details)?.textContent).toContain("94.4%");
    expect(metricTile("第二票 Kappa", details)?.textContent).toContain("0.81");
    expect(metricTile("Token 节省")?.textContent).toContain("40.0%");
  });

  it("opens recent rounds by default for a rater and hides management sections", async () => {
    mockApi();
    await mountDashboard(["rater"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("去标注"));
    expect(document.body.textContent).toContain("第 1 轮");
    expect(document.body.textContent).toContain("第 2 轮");
    expect(document.body.textContent).toContain("焦点轮次、最近轮次与待办入口");
    expect(document.body.textContent).toContain("优先展示评定/仲裁/抓取中的轮次");
    expect(document.body.textContent).not.toContain("健康信号与深入分析");
    expect(document.body.textContent).toContain("最近轮次");
    expect(document.body.textContent).not.toContain("新建评测");
    const roundsToggle = document.querySelector<HTMLButtonElement>(
      'button[aria-controls="dashboard-rounds"]',
    );
    expect(roundsToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("#dashboard-rounds")).not.toBeNull();
    expect(document.querySelector("#focus-health")).toBeNull();
    expect(document.querySelector("#focus-details")).toBeNull();
    expect(findButton("查看这一轮的深入分析")).toBeUndefined();
    expect(document.querySelector("#dashboard-ai-section")).toBeNull();
    expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/rounds");
    expect(apiMock).not.toHaveBeenCalledWith("/api/projects/p1/dashboard");
  });

  it("shows a metrics error inside the expanded area without blanking the focus round", async () => {
    mockApi({ metricsFails: true });
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("第 2 轮"));

    findButton("查看这一轮的深入分析")!.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain("指标加载失败"));
    expect(document.body.textContent).toContain("第 2 轮");
    expect(document.body.textContent).toContain("质量信号");
  });

  it("keeps token savings visible when metrics fail but routing succeeds", async () => {
    mockApi({ metricsFails: true });
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("查看这一轮的深入分析"));
    findButton("查看这一轮的深入分析")!.click();

    await vi.waitFor(() => {
      const details = document.querySelector("#focus-details");
      expect(details).not.toBeNull();
      expect(metricTile("Token 节省", details!)?.textContent).toContain("40.0%");
    });
    expect(document.body.textContent).toContain("指标加载失败");
  });

  it("shows a dash for token savings when routing has no value", async () => {
    mockApi({ metricsFails: true, tokenSavings: null });
    await mountDashboard(["project_manager"]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("查看这一轮的深入分析"));
    findButton("查看这一轮的深入分析")!.click();

    await vi.waitFor(() => {
      const details = document.querySelector("#focus-details");
      expect(details).not.toBeNull();
      expect(metricTile("Token 节省", details!)?.textContent).toContain("—");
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

  it("deep-links the create CTA straight into the round wizard", async () => {
    mockApi();
    await mountDashboard(["project_manager"]);

    await vi.waitFor(() => expect(document.body.textContent).toContain("新建评测轮次"));
    const create = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "新建评测轮次",
    );
    expect(create, "create CTA should render").toBeDefined();
    create!.click();

    expect(routerMock.push).toHaveBeenCalledWith("/projects/p1/rounds?create=1");
  });
});
