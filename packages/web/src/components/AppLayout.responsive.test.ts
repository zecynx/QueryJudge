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
import { useAuthStore } from "../stores/auth";
import AppLayout from "./AppLayout.vue";

const route = reactive({ path: "/projects/p1", fullPath: "/projects/p1", params: { id: "p1" }, query: {} });
mocks.route = route;

interface TestUser { id: string; email: string; name: string; roles: string[] }

function mount(user?: TestUser) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const pinia = createPinia();
  const app = createApp(AppLayout as Component);
  app.use(pinia); app.use(i18n); app.use(ElementPlus);
  if (user) useAuthStore(pinia).user = user;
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
    // Deliberately do not pre-focus: this is the real touch path where the
    // previously focused element is <body>, not the hamburger.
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
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(toggle);
    });
    app.unmount();
  });

  it("keeps the current-user identity and logout in the drawer", async () => {
    mockViewport(768);
    const { app } = mount({
      id: "u1",
      email: "ada@example.com",
      name: "Ada",
      roles: ["rater"],
    });
    await nextTick();
    document.querySelector<HTMLElement>(".nav-toggle")!.click();
    await nextTick();

    const identity = document.querySelector<HTMLElement>(".nav-drawer-user");
    expect(identity, "drawer identity block should render").not.toBeNull();
    expect(identity!.textContent).toContain("Ada");
    expect(identity!.textContent).toContain("ada@example.com");
    expect(document.querySelector(".nav-drawer-logout")?.textContent).toContain("退出");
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
    expect(source).not.toContain("border-radius: 50%");
  });

  it("uses the nav token, keeps 36px targets, and marks the active item", () => {
    const source = readFileSync(resolve(process.cwd(), "src/components/AppLayout.vue"), "utf8");
    expect(source).toContain("--el-menu-item-height: var(--nav-item-height)");
    expect(source).toContain("height: var(--nav-item-height)");
    expect(source).toContain("line-height: var(--nav-item-height)");
    expect(source).not.toContain("padding: 0 10px !important");
    expect(source).toContain("box-shadow: inset 2px 0 0 var(--accent)");
  });

  it("gives the token icon the same header control treatment", () => {
    const source = readFileSync(resolve(process.cwd(), "src/components/AppLayout.vue"), "utf8");
    expect(source).toMatch(
      /\.header-token-button\s*\{[^}]*border:\s*1px solid var\(--line\)[^}]*border-radius:\s*var\(--radius-sm\)/s,
    );
  });

  it("resets the main scroll container on navigation", async () => {
    mockViewport(1440);
    const scrollTo = vi
      .spyOn(Element.prototype, "scrollTo")
      .mockImplementation(() => undefined);
    const { app } = mount();
    await nextTick();
    scrollTo.mockClear();
    route.fullPath = "/settings/tokens";
    await nextTick();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
    app.unmount();
    scrollTo.mockRestore();
  });

  it("scopes header identity hiding so the drawer footer stays visible", () => {
    const source = readFileSync(resolve(process.cwd(), "src/components/AppLayout.vue"), "utf8");
    // The drawer content is teleported but keeps this component's scope id,
    // so an unscoped `.app-user` / `.app-user-email` hide rule kills it too.
    expect(source).toContain(".header-user .app-user,");
    expect(source).toContain(".header-user .app-user-email {");
    expect(source).not.toMatch(/\n\s*\.app-user-email\s*\{\s*display:\s*none/s);
    expect(source).toMatch(/\.nav-drawer-user\s*\{[^}]*text-align:\s*left/s);
    const compact = source.slice(
      source.indexOf("@media (max-width: 959px)"),
      source.indexOf("@media (max-width: 639px)"),
    );
    expect(compact).not.toMatch(/(^|\n)\s*\.app-user\s*[,{]/);
  });
});
