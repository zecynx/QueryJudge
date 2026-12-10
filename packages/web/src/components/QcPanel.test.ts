import { createApp, nextTick, type Component } from "vue";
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
import { useAuthStore } from "../stores/auth";
import QcPanel from "./QcPanel.vue";

const apiMock = vi.mocked(api);

function mountPanel(
  onResampled?: () => void,
  status = "rating",
  mode: string | null = "human",
): HTMLElement {
  const pinia = createPinia();
  setActivePinia(pinia);
  const auth = useAuthStore();
  auth.user = {
    id: "pm1",
    email: "pm@example.com",
    name: "PM",
    roles: ["project_manager"],
  };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(QcPanel as Component, {
    roundId: "round-1",
    status,
    mode,
    onResampled,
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

describe("QcPanel LLM breaker events", () => {
  it("renders recent alert and suspend events with localized detail", async () => {
    apiMock.mockResolvedValue({
      totalJudged: 0,
      agreed: 0,
      agreementRate: null,
      kappa: null,
      kappaThresholdBreached: false,
      golden: { served: 0, correct: 0, accuracy: null },
      suspendedRaters: [],
      alerts: [],
      llmBreakerEvents: [
        {
          id: "event-alert",
          config_id: "config-alert",
          action: "alert",
          at: "2026-12-04T00:00:00.000Z",
          overturned: 1,
          total: 3,
        },
        {
          id: "event-suspend",
          config_id: "config-suspend",
          action: "suspend",
          at: "2026-12-03T00:00:00.000Z",
          overturned: 4,
          total: 5,
        },
      ],
    });

    mountPanel();
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/round-1/qc"),
    );
    await nextTick();

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("LLM 熔断事件");
    });
    expect(document.body.textContent).toContain("翻案率预警");
    expect(document.body.textContent).toContain("已停用配置");
    expect(document.body.textContent).toContain("config-alert");
    expect(document.body.textContent).toContain("config-suspend");
    expect(document.body.textContent).toContain("最近窗口翻案 1 / 3 票");
    expect(document.body.textContent).toContain("最近窗口翻案 4 / 5 票");
  });
});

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

describe("QcPanel load and resample actions", () => {
  it("shows the load error and retries", async () => {
    let calls = 0;
    apiMock.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("offline"));
      return Promise.resolve(QC);
    });
    const el = mountPanel();

    await vi.waitFor(() => expect(el.textContent).toContain("质量数据加载失败"));

    const retry = el.querySelector<HTMLButtonElement>(".error-state button");
    expect(retry, "error state should offer retry").not.toBeNull();
    retry!.click();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(el.textContent).toContain("人工双评一致率"));
    expect(el.textContent).toContain("75.0%");
    expect(el.textContent).not.toContain("质量数据加载失败");
  });

  it("confirms a resample through the dialog and reports the result", async () => {
    const onResampled = vi.fn();
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/rounds/round-1/qc") return Promise.resolve(QC);
      if (path === "/api/rounds/round-1/resample") {
        return Promise.resolve({ sampled: 3, skipped: 1 });
      }
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });
    const el = mountPanel(onResampled, "done");

    await vi.waitFor(() => expect(el.textContent).toContain("发起抽样重评"));

    const open = [...el.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "发起抽样重评",
    );
    expect(open, "resample trigger should render for a done round").not.toBeNull();
    open!.click();

    await vi.waitFor(() => expect(document.querySelector(".app-dialog")).not.toBeNull());
    expect(document.body.textContent).toContain("将按项目配置的抽样比例");

    const confirm = [...document.querySelectorAll<HTMLButtonElement>(".app-dialog button")].find(
      (button) => button.textContent?.trim() === "确认发起",
    );
    expect(confirm, "dialog should offer a confirm action").not.toBeNull();
    confirm!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/rounds/round-1/resample", { method: "POST" }),
    );
    await vi.waitFor(() =>
      expect(el.textContent).toContain("抽样重评已发起：抽取 3 对，跳过 1 对"),
    );
    expect(onResampled).toHaveBeenCalledTimes(1);
  });

  it("shows human agreement and kappa for human mode", async () => {
    apiMock.mockResolvedValue(QC);
    const el = mountPanel(undefined, "rating", "human");
    await vi.waitFor(() => expect(el.textContent).toContain("人工双评一致率"));
    expect(el.textContent).toContain("75.0%");
    expect(el.textContent).toContain("人工双评 Kappa");
    expect(el.textContent).toContain("0.62");
  });

  it("shows second-vote agreement and kappa for cascade mode", async () => {
    apiMock.mockResolvedValue(QC);
    const el = mountPanel(undefined, "rating", "llm_cascade");
    await vi.waitFor(() => expect(el.textContent).toContain("第二票一致率"));
    expect(el.textContent).toContain("94.4%");
    expect(el.textContent).toContain("双票 17 / 18 对一致");
    expect(el.textContent).toContain("第二票 Kappa");
    expect(el.textContent).toContain("0.81");
    expect(el.textContent).toContain("基于 18 对双票样本");
  });

  it("shows AI double agreement for panel mode and sample-insufficient when missing", async () => {
    apiMock.mockResolvedValue({
      ...QC,
      llm: { pairs: 20, agreed: 16, agreementRate: 0.8, kappa: null },
    });
    const el = mountPanel(undefined, "rating", "llm_panel");
    await vi.waitFor(() => expect(el.textContent).toContain("AI 双评一致率"));
    expect(el.textContent).toContain("80.0%");
    expect(el.textContent).toContain("AI 双评 Kappa");
    expect(el.textContent).toContain("样本不足");
  });
});
