import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPinia } from "pinia";
import { createApp, nextTick, reactive, type Component } from "vue";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockViewport, restoreViewport } from "../test/viewport";

const mocks = vi.hoisted(() => ({
  route: null as null | { path: string; fullPath: string; params: Record<string, string>; query: Record<string, string> },
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("../api/client", () => ({ api: vi.fn().mockResolvedValue({ projects: [], demo: false }), ApiError: class extends Error {} }));
vi.mock("vue-router", () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));

import { i18n } from "../i18n";
import AppLayout from "./AppLayout.vue";

const route = reactive({ path: "/projects/p1", fullPath: "/projects/p1", params: { id: "p1" }, query: {} });
mocks.route = route;

function mount() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(AppLayout as Component);
  app.use(createPinia()); app.use(i18n); app.use(ElementPlus);
  app.component("router-view", { template: "<div />" });
  app.mount(el);
  return { app, el };
}

afterEach(() => { document.body.innerHTML = ""; restoreViewport(); });

describe("AppLayout responsive shell", () => {
  it("opens and closes the drawer from the hamburger", async () => {
    const viewport = mockViewport(768);
    const { app } = mount();
    await nextTick();
    const toggle = document.querySelector<HTMLElement>(".nav-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".app-nav-drawer__inner")).not.toBeNull();
    route.fullPath = "/members";
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    viewport.set(1440);
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    app.unmount();
  });

  it("does not render the drawer on desktop", async () => {
    mockViewport(1440);
    const { app } = mount();
    await nextTick();
    expect(document.querySelector(".app-nav-drawer__inner")).toBeNull();
    app.unmount();
  });

  it("closes the drawer on Escape and returns focus to the hamburger", async () => {
    mockViewport(768);
    const { app } = mount();
    await nextTick();
    const toggle = document.querySelector<HTMLElement>(".nav-toggle")!;
    toggle.focus();
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // Element Plus mounts its focus trap one tick after opening; wait until
    // focus has moved into the drawer before pressing Escape.
    await vi.waitFor(() => {
      const panel = document.querySelector(".el-drawer");
      expect(panel).not.toBeNull();
      expect(panel!.contains(document.activeElement)).toBe(true);
    });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    await vi.waitFor(() => {
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
    });
    expect(document.activeElement).toBe(toggle);
    app.unmount();
  });

  it("keeps a single navigation surface between 960 and 1279", async () => {
    mockViewport(1024);
    const { app } = mount();
    await nextTick();
    expect(document.querySelector(".app-aside")).not.toBeNull();
    expect(document.querySelector(".app-nav-drawer")).toBeNull();
    expect(document.querySelector(".app-nav-drawer__inner")).toBeNull();
    app.unmount();
  });

  it("defines the shell breakpoints in source", () => {
    const source = readFileSync(resolve(process.cwd(), "src/components/AppLayout.vue"), "utf8");
    expect(source).toContain("--shell-aside-compact");
    expect(source).toMatch(/@media \(max-width: 959px\)[\s\S]*?\.app-aside\s*\{[^}]*display:\s*none/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?grid-template-areas/s);
  });
});
