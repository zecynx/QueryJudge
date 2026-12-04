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
    if (path === "/api/projects/p1/queries/import") {
      return Promise.resolve({ imported: 1, duplicates: 0, skipped: 0 });
    }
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

  it("submits the selected JSONL format with the pasted content", async () => {
    mockApi();
    await mountPage(QueryImportDialog, { modelValue: true, projectId: "p1" });

    await vi.waitFor(() =>
      expect(document.querySelector(".app-select .el-select__wrapper")).not.toBeNull(),
    );
    document
      .querySelector<HTMLElement>(".app-select .el-select__wrapper")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));

    await vi.waitFor(() => {
      const options = [...document.querySelectorAll(".el-select-dropdown__item")];
      expect(options.some((option) => option.textContent?.includes("JSONL"))).toBe(true);
    });
    const jsonl = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")].find(
      (option) => option.textContent?.includes("JSONL"),
    );
    jsonl?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    const textarea = document.querySelector<HTMLTextAreaElement>(".app-dialog textarea");
    expect(textarea).not.toBeNull();
    textarea!.value = '{"query":"q1"}\n{"query":"q2"}';
    textarea!.dispatchEvent(new Event("input", { bubbles: true }));

    const submit = [...document.querySelectorAll<HTMLButtonElement>(".app-dialog .app-button")].find(
      (button) => button.textContent?.trim() === "导入",
    );
    expect(submit).toBeDefined();
    submit!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/projects/p1/queries/import",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            format: "jsonl",
            content: '{"query":"q1"}\n{"query":"q2"}',
          }),
        }),
      ),
    );
  });

  it("deletes a query set after confirming the popconfirm", async () => {
    const set = {
      id: "s1",
      name: "集合 A",
      description: null,
      method: "random",
      member_count: 10,
      referenced_rounds: 0,
      created_at: "2026-11-01T00:00:00Z",
    };
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/query-sets" && !options.method) {
        return Promise.resolve({ sets: [set] });
      }
      if (path === "/api/projects/p1/query-sets/s1" && options.method === "DELETE") {
        return Promise.resolve(undefined);
      }
      if (path === "/api/projects/p1/rounds") return Promise.resolve({ rounds: [] });
      return Promise.resolve({});
    });

    const el = await mountPage(QuerySetsPage);
    await vi.waitFor(() => expect(el.textContent).toContain("集合 A"));

    // ElTable also renders hidden-column clones without row data; click the
    // real fixed-column cell button in the body.
    const deleteButton = [...el.querySelectorAll<HTMLButtonElement>(".app-button--danger")].find(
      (button) => button.closest("td") !== null,
    );
    expect(deleteButton).toBeDefined();
    deleteButton!.click();

    await vi.waitFor(() => {
      const confirm = document.querySelector<HTMLButtonElement>(
        ".el-popconfirm__action .el-button--primary",
      );
      expect(confirm).not.toBeNull();
    });
    document
      .querySelector<HTMLButtonElement>(".el-popconfirm__action .el-button--primary")!
      .click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/query-sets/s1", {
        method: "DELETE",
      }),
    );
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
