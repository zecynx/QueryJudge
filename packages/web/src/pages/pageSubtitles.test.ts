import { createApp, type Component } from "vue";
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

vi.mock("vue-router", () => ({
  useRoute: () => ({ params: { id: "p1" }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import { useAuthStore } from "../stores/auth";
import GoldenBankPage from "./GoldenBankPage.vue";
import QueriesPage from "./QueriesPage.vue";
import QuerySetsPage from "./QuerySetsPage.vue";
import RoundsPage from "./RoundsPage.vue";

const apiMock = vi.mocked(api);

function mockApi() {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/rounds") return Promise.resolve({ rounds: [] });
    if (path === "/api/projects/p1/query-sets") return Promise.resolve({ sets: [] });
    if (path.startsWith("/api/projects/p1/queries")) {
      return Promise.resolve({ queries: [], total: 0 });
    }
    if (path.startsWith("/api/projects/p1/golden-tasks")) return Promise.resolve({ items: [] });
    if (path === "/api/projects/p1") {
      return Promise.resolve({ gradingConfig: { levels: 4 } });
    }
    return Promise.resolve({});
  });
}

async function mountPage(page: Component): Promise<HTMLElement> {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = {
    id: "u1",
    email: "user@example.com",
    name: "User",
    roles: ["tenant_admin"],
  };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(page);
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

// The subtitle is a one-line purpose statement that must render BELOW the
// page title. .page-header is a row-direction flex container, so a subtitle
// placed as its direct child would render beside the title instead.
describe("page subtitles render below their titles", () => {
  const pages: Array<[string, Component]> = [
    ["RoundsPage", RoundsPage],
    ["QueriesPage", QueriesPage],
    ["QuerySetsPage", QuerySetsPage],
    ["GoldenBankPage", GoldenBankPage],
  ];

  it.each(pages)("%s: title and subtitle share a block wrapper", async (_name, page) => {
    mockApi();
    const el = await mountPage(page);
    const title = el.querySelector("h1.page-title, h1.page-header__title");
    const subtitle = el.querySelector("p.page-subtitle, p.page-header__subtitle");
    expect(title).not.toBeNull();
    expect(subtitle).not.toBeNull();

    if (title!.classList.contains("page-header__title")) {
      // Migrated PageHeader: title sits in the heading row, subtitle is a
      // sibling block below it inside the page-header main column.
      const main = title!.closest(".page-header__main");
      expect(main).not.toBeNull();
      expect(subtitle!.parentElement).toBe(main);
      expect(main!.contains(title)).toBe(true);
      expect(el.querySelector(".page-header > p.page-header__subtitle")).toBeNull();
      return;
    }

    expect(subtitle!.parentElement).toBe(title!.parentElement);
    expect(subtitle!.parentElement!.classList.contains("page-header-main")).toBe(true);
    // Never a direct flex item of the row-direction header (nor of
    // GoldenBank's row-direction .page-header-left).
    expect(el.querySelector(".page-header > p.page-subtitle")).toBeNull();
    expect(el.querySelector(".page-header-left > p.page-subtitle")).toBeNull();
  });

  it("RoundsPage puts its primary action in PageHeader actions", async () => {
    mockApi();
    const el = await mountPage(RoundsPage);

    await vi.waitFor(() => expect(el.querySelector(".page-header__actions")).not.toBeNull());
    expect(el.querySelector(".page-header__actions")?.textContent).toContain("新建评测轮次");
  });
});
