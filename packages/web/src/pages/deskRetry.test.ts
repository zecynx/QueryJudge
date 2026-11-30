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
import ArbitrationPage from "./ArbitrationPage.vue";
import RatingPage from "./RatingPage.vue";
import { useArbitrationStore } from "../stores/arbitration";
import { useRatingStore } from "../stores/rating";

const apiMock = vi.mocked(api);

/** Mounts a desk page at its project-scoped URL with the real router, pinia,
 * i18n, and Element Plus, so template-level behavior (like the retry
 * button's click handler) runs exactly as in production. */
async function mountDesk(component: Component, url: string) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/projects/:id/tasks", component: RatingPage },
      { path: "/projects/:id/arbitration", component: ArbitrationPage },
    ],
  });
  await router.push(url);
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(component);
  app.use(pinia);
  app.use(router);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  return el;
}

function clickRetry(el: HTMLElement): void {
  const button = [...el.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("重试"),
  );
  expect(button, "retry button should be rendered in the load-error state").toBeDefined();
  button!.click();
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

describe("desk load-error retry", () => {
  it("rating retry re-claims a task for the current project", async () => {
    apiMock.mockRejectedValue(new Error("network"));
    const el = await mountDesk(RatingPage, "/projects/p1/tasks");
    const store = useRatingStore();
    await vi.waitFor(() => expect(store.error).toBe("load_error"));

    apiMock.mockReset();
    apiMock.mockResolvedValue({ task: null });
    clickRetry(el);

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/tasks/next"),
    );
  });

  it("arbitration retry re-claims a case for the current project", async () => {
    apiMock.mockRejectedValue(new Error("network"));
    const el = await mountDesk(ArbitrationPage, "/projects/p1/arbitration");
    const store = useArbitrationStore();
    await vi.waitFor(() => expect(store.error).toBe("load_error"));

    apiMock.mockReset();
    apiMock.mockResolvedValue({ case: null });
    clickRetry(el);

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/arbitration/next"),
    );
  });
});
