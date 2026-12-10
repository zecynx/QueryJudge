import { createApp, type App as VueApp, type Component } from "vue";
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

vi.mock("vue-router", () => ({
  useRoute: () => ({ params: { id: "p1" }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { ApiError, api } from "../api/client";
import { i18n } from "../i18n";
import GoldenBankPage from "./GoldenBankPage.vue";
import SearchSourcesPage from "./SearchSourcesPage.vue";

const apiMock = vi.mocked(api);
const mounted: VueApp[] = [];

const goldenTask = {
  id: "g1",
  query_text: "无线耳机",
  product: { id: "p1", title: "蓝牙耳机" },
  grade: 2,
  rationale: "标题与查询高度相关",
  use_count: 3,
  active: true,
  created_at: "2026-11-01T00:00:00Z",
};

const searchSource = {
  id: "s1",
  name: "商品搜索",
  type: "elasticsearch",
  endpoint: "https://search.example.com/products",
  auth_config: { type: "header", name: "Authorization", value: "••••" },
  request_tpl: { query: "{query}" },
  response_map: { items: "$.hits.hits" },
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-02T00:00:00Z",
};

const templates = {
  templates: [
    {
      type: "generic",
      name: "通用 REST",
      request_tpl: { q: "{query}" },
      response_map: { items: "$.results" },
    },
    {
      type: "elasticsearch",
      name: "Elasticsearch",
      request_tpl: { query: { match: { title: "{query}" } } },
      response_map: { items: "$.hits.hits" },
    },
    {
      type: "solr",
      name: "Solr",
      request_tpl: { q: "{query}" },
      response_map: { items: "$.response.docs" },
    },
  ],
};

function mountPage(page: Component): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(page);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  mounted.push(app);
  return el;
}

function bodyButton(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("td .app-button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

function dialogButton(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>(".app-dialog button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

async function openSelect(wrapper: HTMLElement, label: string): Promise<void> {
  wrapper.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await vi.waitFor(() => {
    const options = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")];
    expect(options.some((option) => option.textContent?.trim() === label)).toBe(true);
  });
  const option = [...document.querySelectorAll<HTMLElement>(".el-select-dropdown__item")].find(
    (item) => item.textContent?.trim() === label,
  );
  option!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  apiMock.mockReset();
  document.body.innerHTML = "";
});

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("golden bank page", () => {
  it("renders the empty state with the next step and calibration entry", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/golden-tasks") return Promise.resolve({ items: [] });
      if (path === "/api/projects/p1") return Promise.resolve({ gradingConfig: { levels: 4 } });
      return Promise.resolve({});
    });

    const el = mountPage(GoldenBankPage);
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/golden-tasks"),
    );
    await vi.waitFor(() => {
      expect(el.querySelector(".data-table")).toBeNull();
      expect(el.querySelector(".empty-state")).not.toBeNull();
    });

    expect(el.querySelector(".page-header__title")?.textContent).toContain("黄金题库");
    expect(el.querySelector(".page-header__subtitle")?.textContent).toContain("人工维护的标准答案题");
    expect(el.querySelector(".page-header__actions")?.textContent).toContain("去校准");
    expect(el.querySelector(".empty-state")?.textContent).toContain("暂无黄金题");
    expect(el.querySelector(".empty-state")?.textContent).toContain("从查询中挑选标准答案题");
    expect(el.querySelector(".filter-bar")?.textContent).toContain("共 0 道黄金题");
  });

  it("shows the error state and retries the list request", async () => {
    let attempts = 0;
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/golden-tasks") {
        attempts += 1;
        if (attempts === 1) return Promise.reject(new Error("boom"));
        return Promise.resolve({ items: [] });
      }
      if (path === "/api/projects/p1") return Promise.resolve({ gradingConfig: { levels: 4 } });
      return Promise.resolve({});
    });

    const el = mountPage(GoldenBankPage);
    await vi.waitFor(() => expect(el.querySelector(".error-state")).not.toBeNull());

    expect(el.querySelector(".error-state")?.textContent).toContain("题库加载失败");
    expect(el.querySelector(".empty-state")).toBeNull();

    el.querySelector<HTMLButtonElement>(".error-state .app-button")!.click();
    await vi.waitFor(() => expect(el.querySelector(".empty-state")).not.toBeNull());
    expect(attempts).toBe(2);
  });

  it("toggles a task through the row action with the existing payload", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/golden-tasks" && !options.method) {
        return Promise.resolve({ items: [goldenTask] });
      }
      if (path === "/api/projects/p1/golden-tasks/g1" && options.method === "PATCH") {
        return Promise.resolve(undefined);
      }
      if (path === "/api/projects/p1") return Promise.resolve({ gradingConfig: { levels: 4 } });
      return Promise.resolve({});
    });

    const el = mountPage(GoldenBankPage);
    await vi.waitFor(() => expect(el.textContent).toContain("无线耳机"));

    expect(el.querySelector("th.el-table-fixed-column--left")?.textContent).toContain("查询");
    expect(el.querySelector("td.el-table-fixed-column--left")?.textContent).toContain("无线耳机");

    bodyButton(el, "下架")!.click();
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/golden-tasks/g1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: false }),
      }),
    );
  });

  it("marks required fields and submits the manual add payload", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/golden-tasks" && options.method === "POST") {
        return Promise.resolve(undefined);
      }
      if (path === "/api/projects/p1/golden-tasks") return Promise.resolve({ items: [] });
      if (path.startsWith("/api/projects/p1/queries")) {
        return Promise.resolve({
          queries: [{ id: "q1", text: "耳机查询" }],
          total: 1,
        });
      }
      if (path === "/api/projects/p1") return Promise.resolve({ gradingConfig: { levels: 4 } });
      return Promise.resolve({});
    });

    const el = mountPage(GoldenBankPage);
    await vi.waitFor(() => {
      expect(el.querySelector(".data-table")).toBeNull();
      expect(el.querySelector(".empty-state")).not.toBeNull();
    });

    el.querySelector<HTMLButtonElement>(".page-header__actions .app-button--primary")!.click();
    await vi.waitFor(() => expect(document.querySelector(".app-dialog .app-form")).not.toBeNull());

    // Regression guard: AppFormItem must not coerce an omitted `required`
    // prop to false and strip the form rules' required flag.
    expect(document.querySelectorAll(".app-dialog .el-form-item.is-required")).toHaveLength(4);

    const selects = document.querySelectorAll<HTMLElement>(
      ".app-dialog .app-form .app-select .el-select__wrapper",
    );
    await openSelect(selects[1], "耳机查询");
    typeInto(document.querySelector<HTMLInputElement>(".app-dialog .app-form .app-input input")!, "p1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await openSelect(selects[2], "2 部分满足");
    typeInto(
      document.querySelector<HTMLTextAreaElement>(".app-dialog textarea")!,
      "标题与查询一致",
    );
    dialogButton("入库")!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/golden-tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query_id: "q1",
          product_id: "p1",
          grade: 2,
          rationale: "标题与查询一致",
        }),
      }),
    );
  });

  it("requires a reason when editing a golden task", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/golden-tasks" && !options.method) {
        return Promise.resolve({ items: [goldenTask] });
      }
      if (path === "/api/projects/p1") return Promise.resolve({ gradingConfig: { levels: 4 } });
      return Promise.resolve({});
    });

    const el = mountPage(GoldenBankPage);
    await vi.waitFor(() => expect(el.textContent).toContain("无线耳机"));

    bodyButton(el, "编辑理由")!.click();
    await vi.waitFor(() => expect(document.querySelector(".app-dialog")).not.toBeNull());

    const textarea = document.querySelector<HTMLTextAreaElement>(".app-dialog textarea")!;
    typeInto(textarea, "   ");
    dialogButton("保存")!.click();

    await vi.waitFor(() =>
      expect(document.querySelector(".app-dialog .app-alert--error")?.textContent).toContain(
        "请填写判定理由",
      ),
    );
    expect(apiMock).not.toHaveBeenCalledWith(
      "/api/projects/p1/golden-tasks/g1",
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("filters golden tasks by query text", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/golden-tasks") {
        return Promise.resolve({
          items: [
            goldenTask,
            {
              ...goldenTask,
              id: "g2",
              query_text: "机械键盘",
              product: { id: "p2", title: "机械键盘 87 键" },
            },
          ],
        });
      }
      if (path === "/api/projects/p1") return Promise.resolve({ gradingConfig: { levels: 4 } });
      return Promise.resolve({});
    });

    const el = mountPage(GoldenBankPage);
    await vi.waitFor(() => expect(el.textContent).toContain("无线耳机"));
    typeInto(el.querySelector<HTMLInputElement>(".filter-bar input")!, "机械键盘");

    await vi.waitFor(() => {
      expect(el.textContent).toContain("机械键盘");
      expect(el.textContent).not.toContain("无线耳机");
    });
  });
});

describe("search sources page", () => {
  it("renders the empty state and prefills the type template", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/search-sources") return Promise.resolve({ items: [] });
      if (path === "/api/search-source-templates") return Promise.resolve(templates);
      return Promise.resolve({});
    });

    const el = mountPage(SearchSourcesPage);
    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/search-sources"),
    );
    await vi.waitFor(() => {
      expect(el.querySelector(".data-table")).toBeNull();
      expect(el.querySelector(".empty-state")).not.toBeNull();
    });

    expect(el.querySelector(".page-header__title")?.textContent).toContain("搜索源");
    expect(el.querySelector(".page-header__subtitle")?.textContent).toContain("配置召回搜索 API");
    expect(el.querySelector(".filter-bar")?.textContent).toContain("共 0 个搜索源");

    el.querySelector<HTMLButtonElement>(".page-header__actions .app-button--primary")!.click();
    await vi.waitFor(() => expect(document.querySelector(".app-dialog .app-form")).not.toBeNull());

    await openSelect(
      document.querySelector<HTMLElement>(".app-dialog .app-form .app-select .el-select__wrapper")!,
      "Elasticsearch",
    );

    const areas = document.querySelectorAll<HTMLTextAreaElement>(".app-dialog textarea");
    await vi.waitFor(() =>
      expect(JSON.parse(areas[0].value)).toEqual(templates.templates[1].request_tpl),
    );
    expect(JSON.parse(areas[1].value)).toEqual(templates.templates[1].response_map);
  });

  it("keeps the masked credential out of the edit field and tests the connection", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/search-sources" && !options.method) {
        return Promise.resolve({ items: [searchSource] });
      }
      if (path === "/api/search-source-templates") return Promise.resolve(templates);
      if (path === "/api/projects/p1/search-sources/s1/test" && options.method === "POST") {
        return Promise.resolve({
          ok: true,
          count: 2,
          sample: [
            { product_id: "p1", title: "蓝牙耳机" },
            { product_id: "p2", title: null },
          ],
        });
      }
      return Promise.resolve({});
    });

    const el = mountPage(SearchSourcesPage);
    await vi.waitFor(() => expect(el.textContent).toContain("商品搜索"));

    bodyButton(el, "编辑")!.click();
    await vi.waitFor(() => expect(document.querySelector(".app-dialog")).not.toBeNull());

    const password = document.querySelector<HTMLInputElement>(".app-dialog input[type='password']");
    expect(password).not.toBeNull();
    expect(password!.value).toBe("");
    expect(password!.placeholder).toBe("留空表示不修改");
    expect(document.querySelector(".app-dialog .credential-hint")?.textContent).toContain("••••");
    expect(
      JSON.parse(document.querySelectorAll<HTMLTextAreaElement>(".app-dialog textarea")[0].value),
    ).toEqual(searchSource.request_tpl);

    typeInto(document.querySelector<HTMLInputElement>(".app-dialog .test-query input")!, "耳机");
    dialogButton("测试")!.click();

    await vi.waitFor(() =>
      expect(document.querySelector(".app-dialog .app-alert--success")?.textContent).toContain(
        "返回 2 条结果",
      ),
    );
    expect(document.querySelector(".app-dialog .test-samples")?.textContent).toContain("蓝牙耳机");
    expect(document.querySelector(".app-dialog .test-samples")?.textContent).toContain("（无标题）");
    expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/search-sources/s1/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query_text: "耳机" }),
    });
  });

  it("classifies a failed connection test as an error result", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/search-sources" && !options.method) {
        return Promise.resolve({ items: [searchSource] });
      }
      if (path === "/api/search-source-templates") return Promise.resolve(templates);
      if (path === "/api/projects/p1/search-sources/s1/test" && options.method === "POST") {
        return Promise.reject(new ApiError(504, "timeout"));
      }
      return Promise.resolve({});
    });

    const el = mountPage(SearchSourcesPage);
    await vi.waitFor(() => expect(el.textContent).toContain("商品搜索"));

    bodyButton(el, "编辑")!.click();
    await vi.waitFor(() => expect(document.querySelector(".app-dialog .test-query")).not.toBeNull());

    typeInto(document.querySelector<HTMLInputElement>(".app-dialog .test-query input")!, "耳机");
    dialogButton("测试")!.click();

    await vi.waitFor(() =>
      expect(document.querySelector(".app-dialog .app-alert--error")?.textContent).toContain(
        "连接失败",
      ),
    );
  });

  it("shows the error state on a failed list load", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/projects/p1/search-sources") {
        return Promise.reject(new Error("boom"));
      }
      if (path === "/api/search-source-templates") return Promise.resolve(templates);
      return Promise.resolve({});
    });

    const el = mountPage(SearchSourcesPage);
    await vi.waitFor(() => expect(el.querySelector(".error-state")).not.toBeNull());

    expect(el.querySelector(".error-state")?.textContent).toContain("搜索源列表加载失败");
    expect(el.querySelector(".empty-state")).toBeNull();
  });

  it("deletes a search source after confirming the popconfirm", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/search-sources" && !options.method) {
        return Promise.resolve({ items: [searchSource] });
      }
      if (path === "/api/search-source-templates") return Promise.resolve(templates);
      if (path === "/api/projects/p1/search-sources/s1" && options.method === "DELETE") {
        return Promise.resolve(undefined);
      }
      return Promise.resolve({});
    });

    const el = mountPage(SearchSourcesPage);
    await vi.waitFor(() => expect(el.textContent).toContain("商品搜索"));

    bodyButton(el, "删除")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector(".el-popconfirm__action .el-button--primary")).not.toBeNull(),
    );
    document.querySelector<HTMLButtonElement>(".el-popconfirm__action .el-button--primary")!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/search-sources/s1", {
        method: "DELETE",
      }),
    );
  });

  it("filters search sources by name", async () => {
    apiMock.mockImplementation((path: string, options: RequestInit = {}) => {
      if (path === "/api/projects/p1/search-sources" && !options.method) {
        return Promise.resolve({
          items: [
            searchSource,
            {
              ...searchSource,
              id: "s2",
              name: "订单搜索",
              endpoint: "https://search.example.com/orders",
            },
          ],
        });
      }
      if (path === "/api/search-source-templates") return Promise.resolve(templates);
      return Promise.resolve({});
    });

    const el = mountPage(SearchSourcesPage);
    await vi.waitFor(() => expect(el.textContent).toContain("商品搜索"));
    typeInto(el.querySelector<HTMLInputElement>(".filter-bar input")!, "订单");

    await vi.waitFor(() => {
      expect(el.textContent).toContain("订单搜索");
      expect(el.textContent).not.toContain("商品搜索");
    });
  });
});
