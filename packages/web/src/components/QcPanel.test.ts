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

function mountPanel() {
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
    status: "rating",
  });
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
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
