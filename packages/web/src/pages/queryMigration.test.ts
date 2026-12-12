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
import { buildSpec } from "../utils/querySetWizard";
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

async function mountPage(
  component: Component,
  props: Record<string, unknown> = {},
  roles: string[] = ["tenant_admin"],
) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = {
    id: "u1",
    email: "a@b.com",
    name: "A",
    roles,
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

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function wizardButton(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>(".app-dialog .app-button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

function clickWizardButton(text: string): void {
  const button = wizardButton(text);
  expect(button, `wizard button ${text}`).toBeDefined();
  button!.click();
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
    expect(el.querySelector(".page-header__actions")?.textContent).toContain("导入查询");
    expect(el.querySelector(".filter-bar__actions")).toBeNull();
    expect(el.querySelector(".empty-state")?.textContent).toContain("暂无查询");
  });

  it("hides the import action from raters", async () => {
    mockApi();
    const el = await mountPage(QueriesPage, {}, ["rater"]);

    await vi.waitFor(() => expect(el.querySelector(".filter-bar")).not.toBeNull());
    expect(el.querySelector(".page-header__actions")?.textContent).not.toContain("导入查询");
  });

  it("searches the query library through the API", async () => {
    const urls: string[] = [];
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/rounds") return Promise.resolve({ rounds: [] });
      if (path.startsWith("/api/projects/p1/queries?")) {
        urls.push(path);
        const filtered = path.includes("q=");
        return Promise.resolve({
          queries: filtered
            ? [
                {
                  id: "q2",
                  text: "机械键盘",
                  category: "electronics",
                  queryType: "product",
                  frequency: 10,
                  createdAt: "2026-12-02T00:00:00.000Z",
                },
              ]
            : [
                {
                  id: "q1",
                  text: "无线耳机",
                  category: "electronics",
                  queryType: "product",
                  frequency: 20,
                  createdAt: "2026-12-01T00:00:00.000Z",
                },
              ],
          total: 1,
        });
      }
      return Promise.resolve({});
    });

    const el = await mountPage(QueriesPage);
    await vi.waitFor(() => expect(el.textContent).toContain("无线耳机"));
    typeInto(el.querySelector<HTMLInputElement>(".filter-bar input")!, "机械键盘");

    await vi.waitFor(() => {
      expect(urls.some((url) => url.includes("q="))).toBe(true);
      const query = urls.find((url) => url.includes("q="))!;
      expect(new URL(query, "http://x").searchParams.get("q")).toBe("机械键盘");
      expect(el.textContent).toContain("机械键盘");
      expect(el.textContent).not.toContain("无线耳机");
    });
  });

  it("renders the query sets page through PageHeader / FilterBar / EmptyState", async () => {
    mockApi();
    const el = await mountPage(QuerySetsPage);

    await vi.waitFor(() => expect(el.querySelector(".filter-bar")).not.toBeNull());
    expect(el.querySelector(".page-header__title")?.textContent).toContain("查询集");
    expect(el.querySelector(".page-header__actions")?.textContent).toContain("抽样建集");
    expect(el.querySelector(".filter-bar__actions")).toBeNull();
    expect(el.querySelector(".empty-state")?.textContent).toContain("暂无查询集");
  });

  it("filters query sets by name", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/query-sets") {
        return Promise.resolve({
          sets: [
            {
              id: "s1",
              name: "流量抽样",
              method: "random",
              member_count: 20,
              referenced_rounds: 0,
              created_at: "2026-12-01T00:00:00.000Z",
            },
            {
              id: "s2",
              name: "长尾抽样",
              method: "stratified",
              member_count: 10,
              referenced_rounds: 0,
              created_at: "2026-12-02T00:00:00.000Z",
            },
          ],
        });
      }
      return Promise.resolve({});
    });

    const el = await mountPage(QuerySetsPage);
    await vi.waitFor(() => expect(el.textContent).toContain("流量抽样"));
    typeInto(el.querySelector<HTMLInputElement>(".filter-bar input")!, "长尾");

    await vi.waitFor(() => {
      expect(el.textContent).toContain("长尾抽样");
      expect(el.textContent).not.toContain("流量抽样");
    });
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
    const deleteButton = [
      ...el.querySelectorAll<HTMLButtonElement>(".app-button--danger-ghost"),
    ].find(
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

  it("offers 抽样建集 on the query sets page and opens the wizard", async () => {
    mockApi();
    const el = await mountPage(QuerySetsPage);

    await vi.waitFor(() =>
      expect(el.textContent).toContain("抽样建集"),
    );
    const create = [...el.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "抽样建集",
    );
    expect(create).not.toBeUndefined();
    create!.click();

    await vi.waitFor(() =>
      expect(document.querySelector(".app-dialog")).not.toBeNull(),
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

  it("walks the stratified/manual wizard and posts the buildSpec payload", async () => {
    let previewCalls = 0;
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/query-sets/preview") {
        previewCalls += 1;
        return Promise.resolve({
          stats: {
            frameSize: 100,
            excludedNullFrequency: 0,
            strata: [
              { key: "head", population: 60, quota: 0 },
              { key: "tail", population: 40, quota: 0 },
            ],
          },
          estimated_size: 15,
        });
      }
      if (path === "/api/projects/p1/query-sets" && options.method === "POST") {
        return Promise.resolve({ set: { id: "s1", name: "分层测试集" } });
      }
      return Promise.resolve({});
    });

    await mountPage(QuerySetWizardDialog, { modelValue: true, projectId: "p1" });
    await vi.waitFor(() => expect(document.querySelector(".wizard-steps")).not.toBeNull());

    // Step 0: filters.
    const filterInputs = document.querySelectorAll<HTMLInputElement>(
      ".app-dialog .app-form .app-input input",
    );
    expect(filterInputs).toHaveLength(2);
    typeInto(filterInputs[0], "数码");
    typeInto(filterInputs[1], "navigational");
    clickWizardButton("下一步");

    // Step 1: custom method radios -> stratified/manual + one boundary.
    await vi.waitFor(() =>
      expect(
        document.querySelector<HTMLInputElement>(
          'input[name="query-set-method"][value="stratified"]',
        ),
      ).not.toBeNull(),
    );
    document
      .querySelector<HTMLInputElement>(
        'input[name="query-set-method"][value="stratified"]',
      )!
      .click();
    await vi.waitFor(() =>
      expect(
        document.querySelector<HTMLInputElement>(
          'input[name="query-set-strata-mode"][value="manual"]',
        ),
      ).not.toBeNull(),
    );
    document
      .querySelector<HTMLInputElement>(
        'input[name="query-set-strata-mode"][value="manual"]',
      )!
      .click();
    await vi.waitFor(() => expect(document.querySelector(".boundary-row")).toBeNull());
    clickWizardButton("+ 添加分段");
    await vi.waitFor(() => expect(document.querySelector(".boundary-row")).not.toBeNull());
    typeInto(
      document.querySelector<HTMLInputElement>(".boundary-key input")!,
      "低频",
    );
    typeInto(
      document.querySelector<HTMLInputElement>(".boundary-row .app-number-input input")!,
      "0",
    );
    clickWizardButton("下一步");

    // Step 2: quota preview comes from the mocked preview endpoint, then the
    // custom AppNumberInput cells update the per-stratum quota.
    await vi.waitFor(() => expect(previewCalls).toBe(1));
    await vi.waitFor(() =>
      expect(document.querySelectorAll(".preview-panel .data-table")).toHaveLength(1),
    );
    const quotaInputs = document.querySelectorAll<HTMLInputElement>(
      ".preview-panel .data-table .el-table__body .app-number-input input",
    );
    expect(quotaInputs).toHaveLength(2);
    typeInto(quotaInputs[0], "10");
    typeInto(quotaInputs[1], "5");
    await vi.waitFor(() =>
      expect(document.querySelector(".preview-panel .app-alert--warning")).not.toBeNull(),
    );
    clickWizardButton("下一步");

    // Step 3: seed, then the final preview and name form.
    await vi.waitFor(() =>
      expect(document.querySelector(".seed-input input")).not.toBeNull(),
    );
    typeInto(document.querySelector<HTMLInputElement>(".seed-input input")!, "42");
    clickWizardButton("下一步");

    await vi.waitFor(() => expect(document.querySelector(".name-form")).not.toBeNull());
    await vi.waitFor(() => expect(previewCalls).toBe(2));
    typeInto(
      document.querySelector<HTMLInputElement>(".name-form .app-input input")!,
      "分层测试集",
    );
    clickWizardButton("确认建集");

    const expected = buildSpec({
      method: "stratified",
      category: "数码",
      queryType: "navigational",
      strataMode: "manual",
      manualBoundaries: [{ key: "低频", minFreq: 0 }],
      quota: { head: 10, tail: 5 },
      seed: 42,
    });
    expect(expected.ok).toBe(true);

    await vi.waitFor(() => {
      const call = apiMock.mock.calls.find(
        ([path, options]) =>
          path === "/api/projects/p1/query-sets" &&
          (options as RequestInit | undefined)?.method === "POST",
      );
      expect(call).toBeDefined();
      expect(JSON.parse(String((call![1] as RequestInit).body))).toEqual({
        name: "分层测试集",
        spec: expected.ok ? expected.spec : undefined,
      });
    });
  });
});
