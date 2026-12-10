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

const push = vi.fn();

vi.mock("vue-router", () => ({
  useRoute: () => ({ params: { id: "p1" }, query: {} }),
  useRouter: () => ({ push }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import LlmConfigsPage from "./LlmConfigsPage.vue";

const apiMock = vi.mocked(api);

const CONFIGS = {
  configs: [
    {
      id: "c1",
      name: "主力评分员",
      provider: "openai_compatible" as const,
      endpoint: "https://api.example.com/v1/chat/completions",
      model: "gpt-4o-mini",
      api_key: "••••",
      enabled: true,
      prompt_template: "judge {{query}}",
      prompt_version: 1,
      created_at: "2026-11-01T00:00:00.000Z",
      updated_at: "2026-11-01T00:00:00.000Z",
    },
    {
      id: "c2",
      name: "兜底评分员",
      provider: "workers_ai" as const,
      endpoint: null,
      model: "@cf/meta/llama-3.1-8b-instruct",
      api_key: "",
      enabled: false,
      prompt_template: "judge {{query}}",
      prompt_version: 2,
      created_at: "2026-11-02T00:00:00.000Z",
      updated_at: "2026-11-02T00:00:00.000Z",
    },
  ],
};

const RUNS = {
  runs: [
    {
      id: "run-old-pass",
      llm_config_id: "c1",
      config_name: "主力评分员",
      model: "gpt-4o-mini",
      status: "done",
      prompt_version: 1,
      total: 10,
      done: 10,
      correct: 9,
      accuracy: 0.9,
      kappa: 0.72,
      ece: 0.021,
      confidence_gate: 1,
      created_at: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "run-new-fail",
      llm_config_id: "c1",
      config_name: "主力评分员",
      model: "gpt-4o-mini",
      status: "done",
      prompt_version: 1,
      total: 10,
      done: 10,
      correct: 8,
      accuracy: 0.8,
      kappa: 0.61,
      ece: 0.042,
      confidence_gate: 0,
      created_at: "2026-12-03T00:00:00.000Z",
    },
  ],
};

function mockApi(
  options: { configs?: typeof CONFIGS; runs?: typeof RUNS } = {},
): void {
  const runs = options.runs ?? RUNS;
  apiMock.mockImplementation((path: string, init?: RequestInit) => {
    if (path === "/api/projects/p1/llm-configs" && init?.method === undefined) {
      return Promise.resolve(options.configs ?? CONFIGS);
    }
    if (path === "/api/projects/p1/llm-configs/c1" && init?.method === "PATCH") {
      return Promise.resolve({ ...CONFIGS.configs[0], enabled: false });
    }
    if (path === "/api/projects/p1/llm-calibrations") {
      return Promise.resolve(runs);
    }
    if (path.startsWith("/api/projects/p1/llm-calibrations/")) {
      const run = runs.runs.find((candidate) => candidate.id === path.split("/").pop());
      if (!run) return Promise.reject(new Error(`unknown calibration run: ${path}`));
      return Promise.resolve({
        run,
        items: [
          {
            id: "item1",
            golden_task_id: "g1",
            query_text: "无线耳机",
            product_title: "降噪耳机",
            expected_grade: 3,
            llm_grade: 2,
            correct: false,
            reason: "类目不完全匹配",
            status: "done",
            error: null,
          },
        ],
        per_grade: [{ grade: 2, total: 1, correct: 0, accuracy: 0 }],
      });
    }
    if (path === "/api/projects/p1") {
      return Promise.resolve({ qcConfig: { kappaThreshold: 0.6 } });
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

function rosterCard(name: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(".roster-card")].find((card) =>
    card.textContent?.includes(name),
  );
}

function buttonByText(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label,
  );
}

async function mountPage(): Promise<HTMLElement> {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(LlmConfigsPage as Component);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return el;
}

beforeEach(() => {
  apiMock.mockReset();
  push.mockReset();
  document.body.innerHTML = "";
});

describe("AI judge roster", () => {
  it("opens the create dialog from the roster action", async () => {
    mockApi();
    const el = await mountPage();
    await vi.waitFor(() => expect(el.textContent).toContain("新建评分员"));

    buttonByText(el, "新建评分员")!.click();

    await vi.waitFor(() => expect(document.querySelector(".el-dialog")).not.toBeNull());
    expect(document.body.textContent).toContain("模型");
  });

  it("tells managers what to do when the confidence gate is not passing", async () => {
    mockApi();
    const el = await mountPage();
    await vi.waitFor(() => expect(el.textContent).toContain("主力评分员"));

    const card = rosterCard("主力评分员");
    expect(card?.querySelector(".roster-card__gate-hint")?.textContent).toContain(
      "先运行校准",
    );
    expect(card?.textContent).toContain("未通过");
  });

  it("renders each config with its latest metrics and gate label", async () => {
    mockApi();
    const el = await mountPage();

    await vi.waitFor(() => expect(el.textContent).toContain("主力评分员"));

    expect(el.textContent).toContain("兜底评分员");
    expect(el.textContent).toContain("gpt-4o-mini");

    const primary = rosterCard("主力评分员");
    expect(primary).toBeDefined();
    // Latest run is the failed one (2026-12-03), even though an older run passed.
    expect(primary!.textContent).toContain("未通过");
    expect(primary!.textContent).toContain("80.0%");
    expect(primary!.textContent).toContain("0.61");
    expect(primary!.textContent).toContain("0.042");

    const fallback = rosterCard("兜底评分员");
    expect(fallback).toBeDefined();
    expect(fallback!.textContent).toContain("无数据");
  });

  it("shows no data when the only run belongs to an older model", async () => {
    mockApi({
      runs: {
        runs: [
          {
            ...RUNS.runs[1],
            model: "old-model",
          },
        ],
      },
    });
    const el = await mountPage();

    await vi.waitFor(() => expect(rosterCard("主力评分员")).toBeDefined());

    const primary = rosterCard("主力评分员")!;
    expect(primary.textContent).toContain("无数据");
    expect(primary.textContent).not.toContain("未通过");
  });

  it("offers the create and golden-bank next steps when the roster is empty", async () => {
    mockApi({ configs: { configs: [] } });
    const el = await mountPage();

    await vi.waitFor(() => expect(el.textContent).toContain("还没有 AI 评分员"));
    expect(el.textContent).toContain("新建评分员");
    expect(el.textContent).toContain("去黄金题库");

    const golden = buttonByText(el, "去黄金题库");
    golden?.click();
    expect(push).toHaveBeenCalledWith("/projects/p1/golden");
  });

  it("keeps the existing enable toggle when the roster disables a config", async () => {
    mockApi();
    const el = await mountPage();

    await vi.waitFor(() => expect(rosterCard("主力评分员")).toBeDefined());

    buttonByText(rosterCard("主力评分员")!, "停用")?.click();

    await vi.waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/llm-configs/c1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
    });
  });

  it("opens calibration detail with the raw numeric metrics", async () => {
    mockApi();
    const el = await mountPage();

    await vi.waitFor(() => expect(el.textContent).toContain("校准记录"));

    const rows = [...el.querySelectorAll<HTMLElement>(".data-table .el-table__row")];
    expect(rows).toHaveLength(2);
    // Second row is the newest run (run-new-fail).
    buttonByText(rows[1], "明细")?.click();

    await vi.waitFor(() => {
      expect(apiMock).toHaveBeenCalledWith(
        "/api/projects/p1/llm-calibrations/run-new-fail",
      );
    });

    const dialog = [...document.querySelectorAll<HTMLElement>(".el-dialog")].find(
      (candidate) => candidate.textContent?.includes("校准明细"),
    );
    expect(dialog).toBeDefined();
    await vi.waitFor(() => {
      expect(dialog!.textContent).toContain("80.0%");
      expect(dialog!.textContent).toContain("0.61");
      expect(dialog!.textContent).not.toContain("NaN");
    });
  });
});
