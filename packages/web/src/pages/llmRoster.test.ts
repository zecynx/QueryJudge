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

function mockApi(options: { configs?: typeof CONFIGS } = {}): void {
  apiMock.mockImplementation((path: string, init?: RequestInit) => {
    if (path === "/api/projects/p1/llm-configs" && init?.method === undefined) {
      return Promise.resolve(options.configs ?? CONFIGS);
    }
    if (path === "/api/projects/p1/llm-configs/c1" && init?.method === "PATCH") {
      return Promise.resolve({ ...CONFIGS.configs[0], enabled: false });
    }
    if (path === "/api/projects/p1/llm-calibrations") {
      return Promise.resolve(RUNS);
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
});
