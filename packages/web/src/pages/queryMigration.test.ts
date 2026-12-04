import { createApp, type App as VueApp, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import ElementPlus from "element-plus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import QueryImportDialog from "../components/QueryImportDialog.vue";
import QuerySetWizardDialog from "../components/QuerySetWizardDialog.vue";
import { useAuthStore } from "../stores/auth";
import QueriesPage from "./QueriesPage.vue";
import QuerySetsPage from "./QuerySetsPage.vue";

const apiMock = vi.mocked(api);
const mounted: VueApp[] = [];

function mockApi() {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1/rounds") return Promise.resolve({ rounds: [] });
    if (path === "/api/projects/p1/query-sets") return Promise.resolve({ sets: [] });
    if (path.startsWith("/api/projects/p1/query-sets/")) {
      return Promise.resolve({ set: null, members: [], total: 0 });
    }
    if (path.startsWith("/api/projects/p1/queries")) {
      return Promise.resolve({ queries: [], total: 0 });
    }
    return Promise.resolve({});
  });
}

async function mountPage(component: Component, props: Record<string, unknown> = {}) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = {
    id: "u1",
    email: "a@b.com",
    name: "A",
    roles: ["tenant_admin"],
  };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/projects/:id/queries", component: QueriesPage },
      { path: "/projects/:id/query-sets", component: QuerySetsPage },
    ],
  });
  await router.push("/projects/p1/queries");
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(component, props);
  app.use(pinia);
  app.use(router);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  mounted.push(app);
  return el;
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("query library and query sets dark shell", () => {
  it("renders the queries page through PageHeader / FilterBar / EmptyState", async () => {
    mockApi();
    const el = await mountPage(QueriesPage);

    await vi.waitFor(() => expect(el.querySelector(".filter-bar")).not.toBeNull());
    expect(el.querySelector(".page-header__title")?.textContent).toContain("查询库");
    expect(el.querySelector(".empty-state")?.textContent).toContain("暂无查询");
  });

  it("renders the query sets page through PageHeader / FilterBar / EmptyState", async () => {
    mockApi();
    const el = await mountPage(QuerySetsPage);

    await vi.waitFor(() => expect(el.querySelector(".filter-bar")).not.toBeNull());
    expect(el.querySelector(".page-header__title")?.textContent).toContain("查询集");
    expect(el.querySelector(".empty-state")?.textContent).toContain("暂无查询集");
  });

  it("mounts the import dialog on the shared form primitives", async () => {
    mockApi();
    await mountPage(QueryImportDialog, { modelValue: true, projectId: "p1" });

    await vi.waitFor(() =>
      expect(document.querySelector(".app-dialog .app-form")).not.toBeNull(),
    );
    expect(document.querySelector(".app-textarea")).not.toBeNull();
  });

  it("mounts the query set wizard with its five steps", async () => {
    mockApi();
    await mountPage(QuerySetWizardDialog, { modelValue: true, projectId: "p1" });

    await vi.waitFor(() =>
      expect(document.querySelectorAll(".wizard-step")).toHaveLength(5),
    );
    expect(document.querySelector(".app-dialog")).not.toBeNull();
  });
});
