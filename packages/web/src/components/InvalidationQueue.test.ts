import { createApp, nextTick, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ElementPlus from "element-plus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockViewport, restoreViewport } from "../test/viewport";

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
import { useAuthStore } from "../stores/auth";
import InvalidationQueue from "./InvalidationQueue.vue";

const apiMock = vi.mocked(api);

const ITEM = {
  pair_id: "pair-1",
  query_text: "咖啡机",
  product_id: "sku-1",
  prev_grade: 2,
  current_snapshot: {
    title: "咖啡机 A",
    category: "家电",
    image_url: null,
    price: "399",
    attrs: {},
  },
  previous_snapshot: {
    title: "咖啡机 B",
    category: "家电",
    image_url: null,
    price: "299",
    attrs: {},
  },
  changed_fields: ["title", "price"],
};

async function mountQueue(): Promise<HTMLElement> {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = {
    id: "pm1",
    email: "pm@example.com",
    name: "PM",
    roles: ["project_manager"],
  };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(InvalidationQueue as Component, { roundId: "r1" });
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

afterEach(() => {
  restoreViewport();
  document.body.innerHTML = "";
});

describe("invalidation queue", () => {
  it("renders the empty state when no invalidated pairs are pending", async () => {
    apiMock.mockResolvedValue({ items: [] });
    const el = await mountQueue();

    await vi.waitFor(() => expect(el.textContent).toContain("暂无待确认的失效比对对"));
    expect(el.querySelector(".empty-state")).not.toBeNull();
    expect(el.textContent).not.toContain("已选 0 条");
  });

  it("shows the load error and retries", async () => {
    let calls = 0;
    apiMock.mockImplementation(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("offline"));
      return Promise.resolve({ items: [ITEM] });
    });
    const el = await mountQueue();

    await vi.waitFor(() => expect(el.textContent).toContain("失效确认队列加载失败"));

    const retry = el.querySelector<HTMLButtonElement>(".error-state button");
    expect(retry, "error state should offer retry").not.toBeNull();
    retry!.click();

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(el.textContent).toContain("咖啡机"));
  });

  it("rejudges the selected rows through the bulk action", async () => {
    const resolves: Array<{ path: string; body: Record<string, unknown> }> = [];
    apiMock.mockImplementation((path: string, options?: RequestInit) => {
      if (path === "/api/rounds/r1/invalidations") {
        return Promise.resolve({ items: [ITEM] });
      }
      if (path === "/api/rounds/r1/invalidations/resolve") {
        resolves.push({ path, body: JSON.parse(String(options?.body)) });
        return Promise.resolve({});
      }
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });
    const el = await mountQueue();

    await vi.waitFor(() => expect(el.textContent).toContain("咖啡机"));
    selectFirstRow(el);
    await vi.waitFor(() => expect(el.textContent).toContain("已选 1 条"));

    const rejudge = findButton(el, "重新判分");
    expect(rejudge, "rejudge action should render").not.toBeNull();
    rejudge!.click();

    await vi.waitFor(() => expect(resolves).toHaveLength(1));
    expect(resolves[0]?.body).toEqual({ pair_ids: ["pair-1"], action: "rejudge" });
  });

  it("requires a reason before waiving and submits it on confirmation", async () => {
    const resolves: Array<{ path: string; body: Record<string, unknown> }> = [];
    apiMock.mockImplementation((path: string, options?: RequestInit) => {
      if (path === "/api/rounds/r1/invalidations") {
        return Promise.resolve({ items: [ITEM] });
      }
      if (path === "/api/rounds/r1/invalidations/resolve") {
        resolves.push({ path, body: JSON.parse(String(options?.body)) });
        return Promise.resolve({});
      }
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });
    const el = await mountQueue();

    await vi.waitFor(() => expect(el.textContent).toContain("咖啡机"));
    selectFirstRow(el);
    await vi.waitFor(() => expect(el.textContent).toContain("已选 1 条"));

    const waive = findButton(el, "豁免复用");
    expect(waive, "waiver action should render").not.toBeNull();
    waive!.click();

    await vi.waitFor(() => expect(document.querySelector(".app-dialog")).not.toBeNull());

    const confirm = [...document.querySelectorAll<HTMLButtonElement>(".app-dialog button")].find(
      (button) => button.textContent?.trim() === "确认豁免",
    );
    confirm!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("请填写豁免理由"));
    expect(resolves).toHaveLength(0);

    const textarea = document.querySelector<HTMLTextAreaElement>(".app-dialog textarea");
    expect(textarea).not.toBeNull();
    textarea!.value = "历史商品快照仍有效";
    textarea!.dispatchEvent(new Event("input", { bubbles: true }));

    confirm!.click();
    await vi.waitFor(() => expect(resolves).toHaveLength(1));
    expect(resolves[0]?.body).toEqual({
      pair_ids: ["pair-1"],
      action: "reuse",
      reason: "历史商品快照仍有效",
    });
  });

  it("drops a selection that the refreshed queue no longer contains", async () => {
    const other = {
      ...ITEM,
      pair_id: "pair-2",
      query_text: "吸尘器",
      product_id: "sku-2",
    };
    let listCalls = 0;
    apiMock.mockImplementation((path: string) => {
      if (path === "/api/rounds/r1/invalidations") {
        listCalls += 1;
        return Promise.resolve({ items: listCalls === 1 ? [ITEM] : [other] });
      }
      return Promise.reject(new Error(`unexpected api call: ${path}`));
    });
    const el = await mountQueue();

    await vi.waitFor(() => expect(el.textContent).toContain("咖啡机"));
    selectFirstRow(el);
    await vi.waitFor(() => expect(el.textContent).toContain("已选 1 条"));

    findButton(el, "刷新")!.click();
    await vi.waitFor(() => expect(el.textContent).toContain("吸尘器"));

    expect(el.textContent).toContain("已选 0 条");
    expect(findButton(el, "重新判分")!.disabled).toBe(true);
  });

  it("starts the new surface clean when the breakpoint flips", async () => {
    const viewport = mockViewport(1440);
    apiMock.mockResolvedValue({ items: [ITEM] });
    const el = await mountQueue();

    await vi.waitFor(() => expect(el.querySelector(".el-table")).not.toBeNull());
    selectFirstRow(el);
    await vi.waitFor(() => expect(el.textContent).toContain("已选 1 条"));

    viewport.set(375);
    await nextTick();
    await vi.waitFor(() => expect(el.querySelector(".queue-cards")).not.toBeNull());
    expect(el.textContent).toContain("已选 0 条");
  });
});

function selectFirstRow(el: HTMLElement): void {
  const checkbox = el.querySelector<HTMLInputElement>(
    ".el-table__body .el-checkbox__original",
  );
  expect(checkbox, "row selection checkbox should render").not.toBeNull();
  checkbox!.click();
}

function findButton(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}
