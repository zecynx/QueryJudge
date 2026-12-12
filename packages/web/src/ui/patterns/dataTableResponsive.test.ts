import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApp, h, nextTick } from "vue";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockViewport, restoreViewport } from "../../test/viewport";
import DataTable from "./DataTable.vue";

const columns = [
  { key: "status", label: "状态", width: 100, mobile: { hidden: true } },
  { key: "query", label: "查询", minWidth: 200, mobile: { primary: true } },
  { key: "grade", label: "等级", width: 80, mobile: { order: 10 } },
  { key: "time", label: "时间", width: 160, mobile: { order: 20 } },
  { key: "detail", label: "操作", width: 100, mobile: { action: true } },
];
const rows = [{ status: "ok", query: "无线耳机", grade: 3, time: "2026-12-09" }];

function mount(
  onRowClick = vi.fn(),
  options: {
    columns?: typeof columns;
    rows?: Record<string, unknown>[];
    rowClassName?: string;
  } = {},
) {
  const el = document.createElement("div"); document.body.appendChild(el);
  const app = createApp({ render: () => h(DataTable, {
    columns: options.columns ?? columns,
    rows: options.rows ?? rows,
    rowKey: "query",
    rowClassName: options.rowClassName,
    onRowClick,
  }, {
    "cell-grade": ({ value }: { value: unknown }) => h("strong", { class: "grade-cell" }, String(value)),
    "cell-detail": () => h("button", { class: "detail-btn" }, "详情"),
  }) });
  app.use(ElementPlus); app.mount(el);
  return { app, el, onRowClick };
}

afterEach(() => { document.body.innerHTML = ""; restoreViewport(); });

describe("DataTable responsive", () => {
  it("renders cards on phones with title, ordered fields, action slot and hidden columns", async () => {
    mockViewport(375);
    const { app, onRowClick } = mount();
    await nextTick();
    expect(document.querySelector(".data-table__cards")).not.toBeNull();
    expect(document.querySelector(".el-table")).toBeNull();
    expect(document.querySelector(".data-table__card-title")!.textContent).toContain("无线耳机");
    expect(document.querySelector(".data-table__card")!.textContent).not.toContain("状态");
    expect(document.querySelector(".data-table__card-actions .detail-btn")).not.toBeNull();

    // Body slot renders through the card field, and mobile.order wins.
    const fields = [...document.querySelectorAll<HTMLElement>(".data-table__card-field")];
    expect(fields.map((field) => field.querySelector("dt")!.textContent?.trim())).toEqual([
      "等级",
      "时间",
    ]);
    expect(fields[0]!.querySelector(".grade-cell")?.textContent).toBe("3");

    document.querySelector<HTMLElement>(".detail-btn")!.click();
    expect(onRowClick).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>(".data-table__card")!.click();
    expect(onRowClick).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it("exposes a clickable card as a keyboard button", async () => {
    mockViewport(375);
    const { app, onRowClick } = mount();
    await nextTick();
    const card = document.querySelector<HTMLElement>(".data-table__card")!;
    expect(card.getAttribute("role")).toBe("button");
    expect(card.getAttribute("tabindex")).toBe("0");

    card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    card.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }));
    expect(onRowClick).toHaveBeenCalledTimes(2);
    app.unmount();
  });

  it("mirrors rowClassName and never falls back to an action column title", async () => {
    mockViewport(375);
    const actionFirst = [
      { key: "detail", label: "操作", mobile: { action: true } },
      { key: "query", label: "查询" },
    ];
    const { app } = mount(vi.fn(), {
      columns: actionFirst,
      rows: [{ query: "咖啡机", detail: "查看" }],
      rowClassName: "row-flagged",
    });
    await nextTick();

    const card = document.querySelector<HTMLElement>(".data-table__card")!;
    expect(card.classList.contains("row-flagged")).toBe(true);
    const title = document.querySelector(".data-table__card-title")!;
    expect(title.textContent).toContain("咖啡机");
    expect(title.textContent).not.toContain("操作");
    expect(document.querySelector(".data-table__card-actions")!.textContent).toContain("详情");
    app.unmount();
  });

  it("keeps the table on desktop", async () => {
    mockViewport(1440);
    const { app } = mount();
    await nextTick();
    expect(document.querySelector(".data-table__cards")).toBeNull();
    expect(document.querySelector(".el-table")).not.toBeNull();
    app.unmount();
  });

  it("marks desktop table headers with scope=col", async () => {
    mockViewport(1440);
    const { app } = mount();
    await vi.waitFor(() => {
      expect(document.querySelector('th[scope="col"]')).not.toBeNull();
    });
    app.unmount();
  });

  it("disables fixed columns below the laptop breakpoint", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/ui/patterns/DataTable.vue"),
      "utf8",
    );
    expect(source).toContain(':fixed="isCompact ? false : column.fixed"');
  });

  it("shows the empty text in card mode", async () => {
    mockViewport(375);
    const el = document.createElement("div"); document.body.appendChild(el);
    const app = createApp(DataTable, { columns, rows: [], emptyText: "暂无记录" });
    app.use(ElementPlus); app.mount(el);
    await nextTick();
    expect(document.querySelector(".data-table__empty")!.textContent).toContain("暂无记录");
    app.unmount();
  });

  it("hides the empty card copy while loading", async () => {
    mockViewport(375);
    const el = document.createElement("div"); document.body.appendChild(el);
    const app = createApp(DataTable, {
      columns,
      rows: [],
      emptyText: "暂无记录",
      loading: true,
    });
    app.use(ElementPlus); app.mount(el);
    await nextTick();
    expect(document.querySelector(".data-table__empty")).toBeNull();
    expect(document.querySelector(".data-table__loading")?.textContent).toContain("加载中");
    app.unmount();
  });
});
