import { createPinia } from "pinia";
import { createApp, nextTick, type Component } from "vue";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: vi.fn().mockResolvedValue({ projects: [], demo: false }),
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
  useRoute: () => ({ path: "/projects/p1", params: { id: "p1" }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { i18n } from "../i18n";
import AppLayout from "./AppLayout.vue";

function mountLayout() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(AppLayout as Component);
  app.use(createPinia());
  app.use(i18n);
  app.use(ElementPlus);
  app.component("router-view", { template: "<div />" });
  app.mount(el);
  return { app, el };
}

afterEach(() => {
  document.documentElement.classList.remove("dark");
  document.body.innerHTML = "";
});

describe("AppLayout dark theme scope", () => {
  it("adds the dark class while the authenticated layout is mounted", async () => {
    const { app } = mountLayout();
    await nextTick();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    app.unmount();
  });

  it("removes the dark class when the layout unmounts", async () => {
    const { app } = mountLayout();
    await nextTick();
    app.unmount();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
