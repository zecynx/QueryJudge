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

function mount(onRowClick = vi.fn()) {
  const el = document.createElement("div"); document.body.appendChild(el);
  const app = createApp({ render: () => h(DataTable, {
    columns, rows, rowKey: "query", onRowClick,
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
    document.querySelector<HTMLElement>(".detail-btn")!.click();
    expect(onRowClick).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>(".data-table__card")!.click();
    expect(onRowClick).toHaveBeenCalledTimes(1);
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

  it("shows the empty text in card mode", async () => {
    mockViewport(375);
    const el = document.createElement("div"); document.body.appendChild(el);
    const app = createApp(DataTable, { columns, rows: [], emptyText: "暂无记录" });
    app.use(ElementPlus); app.mount(el);
    await nextTick();
    expect(document.querySelector(".data-table__empty")!.textContent).toContain("暂无记录");
    app.unmount();
  });
});
