import { createPinia, setActivePinia } from "pinia";
import ElementPlus from "element-plus";
import { createApp, type App as VueApp, type Component } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { routerReplace, routeQuery } = vi.hoisted(() => ({
  routerReplace: vi.fn(),
  routeQuery: { value: {} as Record<string, string> },
}));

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
  useRoute: () => ({ query: routeQuery.value }),
  useRouter: () => ({ push: vi.fn(), replace: routerReplace }),
}));

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { ApiError, api } from "../api/client";
import { setTheme } from "../composables/useTheme";
import { i18n } from "../i18n";
import LoginPage from "./LoginPage.vue";
import loginSource from "./LoginPage.vue?raw";
import SetupPage from "./SetupPage.vue";
import setupSource from "./SetupPage.vue?raw";
import examSource from "./ExamPage.vue?raw";

const apiMock = vi.mocked(api);
const mounted: VueApp[] = [];

const tokensCss = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");
const themeCss = readFileSync(resolve(process.cwd(), "src/ui/theme.css"), "utf8");

const USER = { id: "u1", email: "user@example.com", name: "管理员", roles: ["tenant_admin"] };

function mountPage(page: Component): HTMLElement {
  const pinia = createPinia();
  setActivePinia(pinia);
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(page);
  app.use(pinia);
  app.use(i18n);
  app.use(ElementPlus);
  app.component("router-link", {
    props: { to: { type: String, required: true } },
    template: '<a :href="to"><slot /></a>',
  });
  app.mount(el);
  mounted.push(app);
  return el;
}

function typeInto(el: HTMLElement, index: number, value: string): void {
  const input = el.querySelectorAll<HTMLInputElement>(".app-input input")[index];
  expect(input, `input ${index} should render`).not.toBeUndefined();
  input!.value = value;
  input!.dispatchEvent(new Event("input", { bubbles: true }));
}

function submitForm(el: HTMLElement): void {
  const form = el.querySelector("form");
  expect(form, "form should render").not.toBeNull();
  form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function findButton(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...el.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

beforeEach(() => {
  apiMock.mockReset();
  routerReplace.mockReset();
  routeQuery.value = {};
  document.body.innerHTML = "";
  localStorage.clear();
  setTheme("light");
});

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("Login page", () => {
  it("renders the auth surface with migrated form primitives and theme toggle", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/auth/me") return Promise.reject(new Error("401"));
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: false });
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(LoginPage);
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/setup/status"));

    const root = el.querySelector(".login-page");
    expect(root?.classList.contains("dark-surface")).toBe(false);
    expect(el.querySelector(".theme-toggle")).not.toBeNull();
    expect(el.querySelector(".app-form")).not.toBeNull();
    expect(el.querySelectorAll(".app-form .app-input")).toHaveLength(2);
    expect(findButton(el, i18n.global.t("page.login.submit"))).toBeDefined();
    const brandImages = el.querySelectorAll<HTMLImageElement>(".brand-mark img");
    expect(brandImages).toHaveLength(2);
    expect(brandImages[0]?.src).toContain("/logo-lockup.svg");
    expect(brandImages[1]?.src).toContain("/logo-lockup-light.svg");
    expect(el.textContent).toContain(i18n.global.t("page.login.brandCaption"));
    expect(el.textContent).toContain(i18n.global.t("page.login.formHint"));
    expect(el.textContent).toContain(i18n.global.t("page.login.tagline"));
  });

  it("offers the setup link when the instance has no users", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/auth/me") return Promise.reject(new Error("401"));
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: true });
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(LoginPage);

    await vi.waitFor(() => {
      expect(el.querySelector(".setup-link")).not.toBeNull();
    });
    const link = el.querySelector<HTMLAnchorElement>(".setup-link");
    expect(link?.getAttribute("href")).toBe("/setup");
    expect(link?.textContent).toBe(i18n.global.t("page.login.goSetup"));
    expect(el.querySelector(".app-alert--warning")).not.toBeNull();
  });

  it("shows the invalid-credentials copy without redirecting", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/auth/me") return Promise.reject(new Error("401"));
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: false });
      if (path === "/api/auth/login") {
        return Promise.reject(new ApiError(401, "invalid_credentials"));
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(LoginPage);
    await vi.waitFor(() => expect(el.querySelectorAll(".app-input input")).toHaveLength(2));
    typeInto(el, 0, "user@example.com");
    typeInto(el, 1, "wrong-password");
    submitForm(el);

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.login.errorInvalidCredentials"));
    });
    expect(el.querySelector(".app-alert--error")).not.toBeNull();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("falls back to the generic login error copy", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/auth/me") return Promise.reject(new Error("401"));
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: false });
      if (path === "/api/auth/login") return Promise.reject(new ApiError(500, "boom"));
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(LoginPage);
    await vi.waitFor(() => expect(el.querySelectorAll(".app-input input")).toHaveLength(2));
    typeInto(el, 0, "user@example.com");
    typeInto(el, 1, "password123");
    submitForm(el);

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.login.errorGeneric"));
    });
  });

  it("logs in and honours the redirect query", async () => {
    routeQuery.value = { redirect: "/projects/p2/rounds" };
    let meCalls = 0;
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/auth/me") {
        meCalls += 1;
        return meCalls === 1
          ? Promise.reject(new Error("401"))
          : Promise.resolve({ user: USER });
      }
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: false });
      if (path === "/api/auth/login") return Promise.resolve({});
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(LoginPage);
    await vi.waitFor(() => expect(el.querySelectorAll(".app-input input")).toHaveLength(2));
    typeInto(el, 0, "  user@example.com  ");
    typeInto(el, 1, "password123");
    submitForm(el);

    await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/projects/p2/rounds"));
    expect(apiMock).toHaveBeenCalledWith("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", password: "password123" }),
    });
  });

  it("skips the form when already signed in", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/auth/me") return Promise.resolve({ user: USER });
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    mountPage(LoginPage);

    await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/projects"));
    expect(apiMock).not.toHaveBeenCalledWith("/api/setup/status");
  });
});

describe("Setup page", () => {
  it("renders the auth surface with the first-user form and theme toggle", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: true });
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(SetupPage);
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledWith("/api/setup/status"));

    const root = el.querySelector(".setup-page");
    expect(root?.classList.contains("dark-surface")).toBe(false);
    expect(el.querySelector(".theme-toggle")).not.toBeNull();
    expect(el.querySelector(".app-form")).not.toBeNull();
    expect(el.querySelectorAll(".app-form .app-input")).toHaveLength(4);
    expect(findButton(el, i18n.global.t("page.setup.submit"))).toBeDefined();
    expect(el.querySelectorAll(".brand-mark img")).toHaveLength(2);
    expect(el.textContent).toContain(i18n.global.t("page.setup.eyebrow"));
    expect(el.textContent).toContain(i18n.global.t("page.setup.description"));
  });

  it("redirects a populated instance to login", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: false });
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    mountPage(SetupPage);

    await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/login"));
  });

  it("blocks a password mismatch before registering", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: true });
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(SetupPage);
    await vi.waitFor(() => expect(el.querySelectorAll(".app-input input")).toHaveLength(4));
    typeInto(el, 0, "管理员");
    typeInto(el, 1, "admin@example.com");
    typeInto(el, 2, "password123");
    typeInto(el, 3, "different123");
    submitForm(el);

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.setup.passwordMismatch"));
    });
    expect(apiMock).not.toHaveBeenCalledWith("/api/auth/register", expect.anything());
  });

  it("registers the first user and enters the app", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: true });
      if (path === "/api/auth/register") return Promise.resolve({});
      if (path === "/api/auth/me") return Promise.resolve({ user: USER });
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(SetupPage);
    await vi.waitFor(() => expect(el.querySelectorAll(".app-input input")).toHaveLength(4));
    typeInto(el, 0, " 管理员 ");
    typeInto(el, 1, " admin@example.com ");
    typeInto(el, 2, "password123");
    typeInto(el, 3, "password123");
    submitForm(el);

    await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/"));
    expect(apiMock).toHaveBeenCalledWith("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@example.com",
        name: "管理员",
        password: "password123",
      }),
    });
  });

  it("follows registration_closed back to login", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: true });
      if (path === "/api/auth/register") {
        return Promise.reject(new ApiError(409, "registration_closed"));
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(SetupPage);
    await vi.waitFor(() => expect(el.querySelectorAll(".app-input input")).toHaveLength(4));
    typeInto(el, 0, "管理员");
    typeInto(el, 1, "admin@example.com");
    typeInto(el, 2, "password123");
    typeInto(el, 3, "password123");
    submitForm(el);

    await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/login"));
  });

  it("shows the generic setup error copy", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/setup/status") return Promise.resolve({ needsSetup: true });
      if (path === "/api/auth/register") return Promise.reject(new ApiError(500, "boom"));
      return Promise.reject(new Error(`unexpected ${path}`));
    });

    const el = mountPage(SetupPage);
    await vi.waitFor(() => expect(el.querySelectorAll(".app-input input")).toHaveLength(4));
    typeInto(el, 0, "管理员");
    typeInto(el, 1, "admin@example.com");
    typeInto(el, 2, "password123");
    typeInto(el, 3, "password123");
    submitForm(el);

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.setup.errorGeneric"));
    });
  });
});

describe("auth global theme", () => {
  it("uses root light tokens and an html.dark override", () => {
    expect(tokensCss).toMatch(/:root\s*\{/);
    expect(tokensCss).toMatch(/html\.dark\s*\{/);
    expect(tokensCss).not.toContain(".dark-surface");
    expect(themeCss).toContain("html.dark");
    expect(themeCss).not.toContain(".dark-surface");
    expect(themeCss).toMatch(/\.el-button--primary:not\(\.is-text\)/);
  });

  it("auth pages avoid page-level theming and direct Element Plus usage", () => {
    for (const source of [loginSource, setupSource]) {
      expect(source).not.toContain("dark-surface");
    }
    for (const source of [loginSource, setupSource, examSource]) {
      expect(source).not.toMatch(/\bfrom\s+["']element-plus["']/);
      expect(source).not.toMatch(/<\/?el-[a-z][\w-]*/);
    }
  });
});
