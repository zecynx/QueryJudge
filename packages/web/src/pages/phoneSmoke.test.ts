import { createApp, type App as VueApp, type Component } from "vue";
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

vi.mock("vue-router", () => ({
  useRoute: () => ({ params: { id: "p1" }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import { mockViewport, restoreViewport } from "../test/viewport";
import DashboardPage from "./DashboardPage.vue";
import ExamPage from "./ExamPage.vue";
import LlmConfigsPage from "./LlmConfigsPage.vue";
import MembersPage from "./MembersPage.vue";
import PerformancePage from "./PerformancePage.vue";

const apiMock = vi.mocked(api);
const mounted: VueApp[] = [];

// Minimal shell-smoke fixtures only. They intentionally cover just the endpoints
// each page needs on mount; keep them in sync with the page suites in this folder
// (dashboard.test.ts, performanceRecords.test.ts, membersProjects.test.ts,
// llmRoster.test.ts, examPage.test.ts) when a page's initial API shape changes.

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
    judging: { mode: "llm_cascade", llm_config_ids: ["c1"] },
  },
];

const PERFORMANCE = {
  raters: [],
  arbitrators: [],
  llm_judges: [],
};

function mockApi(): void {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/dashboard") {
      return Promise.resolve({
        rounds: ROUNDS,
        focus_round_id: "r2",
        health: {
          agreement: { rate: null, agreed: 0, judged: 0 },
          golden: { accuracy: null, correct: 0, served: 0 },
          routing: { total: 10, escalated: 0, rate: 0, token_savings: 0 },
        },
        llm_configs: [],
      });
    }
    if (path === "/api/projects/p1/rounds") return Promise.resolve({ rounds: ROUNDS });
    if (path === "/api/rounds/r2/metrics") {
      return Promise.resolve({
        round_id: "r2",
        status: "rating",
        graded_pairs: 5,
        total_pairs: 10,
        coverage: {
          reused: 0,
          human_agreed: 0,
          human_llm: 0,
          llm: 0,
          arbitration: 0,
          resample_overturns: 0,
        },
      });
    }
    if (path === "/api/rounds/r2/qc") {
      return Promise.resolve({
        totalJudged: 0,
        agreed: 0,
        agreementRate: null,
        kappa: null,
        kappaThresholdBreached: false,
        golden: { served: 0, correct: 0, accuracy: null },
        suspendedRaters: [],
        alerts: [],
        llmBreakerEvents: [],
      });
    }
    if (path === "/api/rounds/r2/routing-report") {
      return Promise.resolve({
        mode: "llm_cascade",
        total_pairs: 10,
        single_vote: 0,
        two_vote: 0,
        escalated: 0,
        triggers: { confidence: 0, slice: 0, audit: 0 },
        second_vote_agreement_rate: null,
        audit_disagreement_rate: null,
        secondary_unavailable: 0,
        token_savings: null,
      });
    }
    if (path === "/api/projects/p1/llm-configs") return Promise.resolve({ configs: [] });
    if (path.startsWith("/api/projects/p1/performance")) return Promise.resolve(PERFORMANCE);
    if (path.startsWith("/api/projects/p1/judgments")) {
      return Promise.resolve({ judgments: [], total: 0 });
    }
    if (path === "/api/members") return Promise.resolve({ members: [] });
    if (path === "/api/roles/available") return Promise.resolve({ roles: [] });
    if (path === "/api/projects/p1/llm-calibrations") return Promise.resolve({ runs: [] });
    if (path === "/api/projects/p1/exam/next") {
      return Promise.resolve({ question: null, result: null });
    }
    if (path === "/api/projects/p1") {
      return Promise.resolve({
        gradingConfig: { levels: 4 },
        qcConfig: { examSize: 10, examPassScore: 0.8 },
      });
    }
    return Promise.resolve({});
  });
}

function mountPage(page: Component): HTMLElement {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = {
    id: "u1",
    email: "user@example.com",
    name: "User",
    roles: ["project_manager"],
  };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(page);
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  mounted.push(app);
  return el;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
  mockViewport(375);
});

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
  restoreViewport();
});

describe.each([
  ["Dashboard", DashboardPage],
  ["Exam", ExamPage],
  ["Performance", PerformancePage],
  ["Members", MembersPage],
  ["LlmConfigs", LlmConfigsPage],
])("%s at 375px", (_name, page) => {
  it("keeps the shared shell and starts without an open dialog", async () => {
    mockApi();
    const el = mountPage(page as Component);
    await settle();

    expect(el.querySelector(".qj-page")).not.toBeNull();
    expect(el.querySelector(".page-header__title")).not.toBeNull();
    expect(document.querySelector(".el-dialog")).toBeNull();
  });
});
