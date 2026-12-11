import { createApp, type App as VueApp, type Component } from "vue";
import ElementPlus from "element-plus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));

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
  useRouter: () => ({ push: routerPush, replace: vi.fn() }),
}));

import { api } from "../api/client";
import { i18n } from "../i18n";
import MyRecordsPage from "./MyRecordsPage.vue";
import PerformancePage from "./PerformancePage.vue";

const apiMock = vi.mocked(api);
const mounted: VueApp[] = [];

const performanceReport = {
  raters: [
    {
      user_id: "u1",
      name: "张三",
      completed: 42,
      daily_avg: 3.5,
      agreement_rate: 0.8,
      overturned_rate: null,
      resample_overturned_rate: 0.25,
      golden_accuracy: 1,
    },
  ],
  arbitrators: [
    { user_id: "u2", name: "李四", arbitrated: 7, upheld_rate: null },
  ],
  llm_judges: [
    {
      llm_config_id: "l1",
      name: "LLM 模型 A",
      model: "gpt-5",
      judged: 12,
      overturned_rate: 0.1,
      final_agreement_rate: null,
    },
  ],
};

const judgment = {
  id: "j1",
  judge_name: null,
  source: "human",
  grade: 2,
  reason: null,
  round_id: "r1",
  round_name: "第一轮",
  query_text: "无线耳机",
  product_title: null,
  created_at: "2026-11-01T08:00:00Z",
};

const assignment = {
  assignment_id: "a1",
  status: "submitted" as const,
  source: "resample" as const,
  query_text: "无线耳机",
  product_title: "蓝牙耳机",
  grade: 2,
  reason: "标题与查询一致",
  assigned_at: "2026-11-01T08:00:00Z",
  submitted_at: "2026-11-01T09:00:00Z",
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

function mockPerformance(path: string): Promise<unknown> {
  if (path.startsWith("/api/projects/p1/performance")) {
    return Promise.resolve(performanceReport);
  }
  if (path === "/api/projects/p1/rounds") {
    return Promise.resolve({
      rounds: [
        { id: "r1", name: "第一轮" },
        { id: "r2", name: "第二轮" },
      ],
    });
  }
  if (path.startsWith("/api/projects/p1/judgments")) {
    return Promise.resolve({ judgments: [judgment], total: 25 });
  }
  return Promise.resolve({});
}

beforeEach(() => {
  apiMock.mockReset();
  routerPush.mockReset();
  document.body.innerHTML = "";
});

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("performance page", () => {
  it("renders three leaderboards plus judgments with fixed names and null metrics", async () => {
    apiMock.mockImplementation((path: string) => mockPerformance(path));
    const el = mountPage(PerformancePage);

    await vi.waitFor(() => expect(el.textContent).toContain("张三"));

    expect(el.querySelector(".page-header__title")?.textContent).toContain("绩效报表");
    expect(el.querySelector(".page-header__subtitle")?.textContent).toContain("判分表现");
    expect(el.querySelector(".filter-bar .app-date-picker")).not.toBeNull();
    expect(el.querySelector(".filter-bar .round-select")).not.toBeNull();
    expect(el.querySelector(".page-header__actions")?.textContent).toContain("下载 CSV");
    expect(el.querySelector(".filter-bar__actions")).toBeNull();

    const tables = el.querySelectorAll<HTMLElement>(".data-table");
    expect(tables).toHaveLength(4);

    const raters = tables[0];
    const raterHeaders = [...raters.querySelectorAll("th")].map((th) => th.textContent?.trim());
    expect(raterHeaders).toContain("姓名");
    expect(raterHeaders).toContain("完成量");
    expect(raterHeaders).toContain("被仲裁翻案率");
    expect(raterHeaders).toContain("标准题准确率");
    expect(raters.querySelector("th.el-table-fixed-column--left")).not.toBeNull();
    expect(raters.textContent).toContain("80.0%");
    expect(raters.textContent).toContain("25.0%");
    expect(raters.textContent).toContain("3.5");

    const arbitrators = tables[1];
    expect(arbitrators.textContent).toContain("维持率");
    expect(arbitrators.querySelector("th.el-table-fixed-column--left")).not.toBeNull();

    const llmJudges = tables[2];
    expect(llmJudges.textContent).toContain("模型");
    expect(llmJudges.textContent).toContain("与终判一致率");
    expect(llmJudges.querySelector("th.el-table-fixed-column--left")).not.toBeNull();

    expect(el.textContent).toContain("判定明细");
    const judgments = tables[3];
    expect(judgments.textContent).toContain("第一轮");
    expect(judgments.textContent).toContain("人工");
    expect(judgments.textContent).toContain("—");
    expect(judgments.querySelector("th.el-table-fixed-column--left")?.textContent).toContain(
      "查询",
    );
    expect(judgments.querySelector("td.el-table-fixed-column--left")?.textContent).toContain(
      "无线耳机",
    );
    expect(el.querySelector(".app-pagination")).not.toBeNull();
  });

  it("summarizes report coverage and marks the drilldown filter scope", async () => {
    apiMock.mockImplementation((path: string) => mockPerformance(path));
    const el = mountPage(PerformancePage);

    await vi.waitFor(() => expect(el.textContent).toContain("张三"));

    const summary = el.querySelector(".performance-summary");
    expect(summary).not.toBeNull();
    expect(summary?.textContent).toContain("标注员");
    expect(summary?.textContent).toContain("仲裁员");
    expect(summary?.textContent).toContain("AI 评分员");
    expect(summary?.textContent).toContain("累计完成判分");
    expect(el.textContent).toContain("同步上方时间与轮次");
  });

  it("reloads with the round filter and downloads the matching CSV", async () => {
    apiMock.mockImplementation((path: string) => mockPerformance(path));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(["name,completed"])),
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:performance");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    const el = mountPage(PerformancePage);
    await vi.waitFor(() => expect(el.textContent).toContain("张三"));

    await openSelect(
      el.querySelector<HTMLElement>(".round-select .el-select__wrapper")!,
      "第一轮",
    );

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/projects/p1/performance?round_id=r1&include_counts=1",
      ),
    );

    el.querySelector<HTMLButtonElement>(".page-header__actions .app-button")!.click();

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/v1/projects/p1/performance.csv?round_id=r1",
        { credentials: "same-origin" },
      ),
    );
  });

  it("renders each table's empty copy when the report has no rows", async () => {
    apiMock.mockImplementation((path: string) => {
      if (path.startsWith("/api/projects/p1/performance")) {
        return Promise.resolve({ raters: [], arbitrators: [], llm_judges: [] });
      }
      if (path === "/api/projects/p1/rounds") return Promise.resolve({ rounds: [] });
      if (path.startsWith("/api/projects/p1/judgments")) {
        return Promise.resolve({ judgments: [], total: 0 });
      }
      return Promise.resolve({});
    });

    const el = mountPage(PerformancePage);

    await vi.waitFor(() => {
      expect(el.textContent).toContain("暂无标注员数据");
      expect(el.textContent).toContain("暂无仲裁员数据");
      expect(el.textContent).toContain("暂无 AI 评分员数据");
      expect(el.textContent).toContain("暂无判定数据");
      expect(el.textContent).not.toContain("NaN");
    });
    expect(el.querySelector(".error-state")).toBeNull();
    expect(el.querySelector(".skeleton-stack")).toBeNull();
  });

  it("shows the error state and retries the report request", async () => {
    let attempts = 0;
    apiMock.mockImplementation((path: string) => {
      if (path.startsWith("/api/projects/p1/performance")) {
        attempts += 1;
        if (attempts === 1) return Promise.reject(new Error("boom"));
        return Promise.resolve(performanceReport);
      }
      if (path === "/api/projects/p1/rounds") return Promise.resolve({ rounds: [] });
      if (path.startsWith("/api/projects/p1/judgments")) {
        return Promise.resolve({ judgments: [], total: 0 });
      }
      return Promise.resolve({});
    });

    const el = mountPage(PerformancePage);
    await vi.waitFor(() => expect(el.querySelector(".error-state")).not.toBeNull());

    expect(el.querySelector(".error-state")?.textContent).toContain("绩效数据加载失败");

    el.querySelector<HTMLButtonElement>(".error-state .app-button")!.click();

    await vi.waitFor(() => expect(el.textContent).toContain("张三"));
    expect(attempts).toBe(2);
  });

  it("drills down from a rater row to judgments and supports date presets", async () => {
    apiMock.mockImplementation((path: string) => mockPerformance(path));
    const el = mountPage(PerformancePage);
    await vi.waitFor(() => expect(el.textContent).toContain("张三"));

    const drillBtn = [...el.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "明细",
    );
    expect(drillBtn).toBeDefined();
    drillBtn!.click();

    await vi.waitFor(() => {
      expect(el.textContent).toContain("当前下钻：张三");
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringContaining("/api/projects/p1/judgments?limit=20&offset=0&user_id=u1"),
      );
    });

    const preset7d = [...el.querySelectorAll<HTMLButtonElement>(".date-preset-btn")].find(
      (btn) => btn.textContent?.trim() === "近 7 天",
    );
    expect(preset7d).toBeDefined();
    preset7d!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        expect.stringMatching(/\/api\/projects\/p1\/performance\?from=\d+&to=\d+&include_counts=1/),
      ),
    );
  });
});

describe("my records page", () => {
  it("renders the assignment history fields through the shared table", async () => {
    apiMock.mockImplementation(() =>
      Promise.resolve({ assignments: [assignment], total: 1 }),
    );

    const el = mountPage(MyRecordsPage);
    await vi.waitFor(() => expect(el.textContent).toContain("无线耳机"));

    expect(el.querySelector(".page-header__title")?.textContent).toContain("我的记录");
    expect(el.querySelector(".page-header__subtitle")?.textContent).toContain(
      "领取与提交的标注记录",
    );
    expect(apiMock).toHaveBeenCalledWith(
      "/api/projects/p1/my/assignments?limit=20&offset=0",
    );

    expect(el.querySelector(".data-table")).not.toBeNull();
    const fixedHeaders = [
      ...el.querySelectorAll("th.el-table-fixed-column--left"),
    ].map((header) => header.textContent?.trim());
    expect(fixedHeaders).toEqual(expect.arrayContaining(["状态", "查询"]));
    const fixedCells = [...el.querySelectorAll("td.el-table-fixed-column--left")].map((cell) =>
      cell.textContent?.trim(),
    );
    expect(fixedCells.some((text) => text?.includes("已提交"))).toBe(true);
    expect(fixedCells.some((text) => text?.includes("无线耳机"))).toBe(true);
    expect(el.textContent).toContain("已提交");
    expect(el.textContent).toContain("蓝牙耳机");
    expect(el.textContent).toContain("2 部分满足");
    expect(el.textContent).toContain("标题与查询一致");
    expect(el.textContent).toContain("重评");
    expect(el.textContent).not.toContain("还没有标注记录");
  });

  it("sends the status filter and paginates without changing the API shape", async () => {
    apiMock.mockImplementation(() =>
      Promise.resolve({ assignments: [assignment], total: 45 }),
    );

    const el = mountPage(MyRecordsPage);
    await vi.waitFor(() => expect(el.textContent).toContain("无线耳机"));

    expect(el.querySelector(".app-pagination")).not.toBeNull();

    await openSelect(
      el.querySelector<HTMLElement>(".status-filter .el-select__wrapper")!,
      "已提交",
    );

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/projects/p1/my/assignments?limit=20&offset=0&status=submitted",
      ),
    );

    const pageTwo = [...el.querySelectorAll<HTMLElement>(".app-pagination .el-pager li")].find(
      (item) => item.textContent?.trim() === "2",
    );
    expect(pageTwo).toBeDefined();
    pageTwo!.click();

    await vi.waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith(
        "/api/projects/p1/my/assignments?limit=20&offset=20&status=submitted",
      ),
    );
  });

  it("renders the empty state with the rating entry when there are no records", async () => {
    apiMock.mockImplementation(() => Promise.resolve({ assignments: [], total: 0 }));

    const el = mountPage(MyRecordsPage);

    await vi.waitFor(() => expect(el.querySelector(".empty-state")).not.toBeNull());
    expect(el.querySelector(".data-table")).toBeNull();
    expect(el.querySelector(".app-pagination")).toBeNull();
    expect(el.querySelector(".empty-state")?.textContent).toContain("还没有标注记录");
    expect(el.querySelector(".empty-state")?.textContent).toContain(
      "提交后记录会出现在这里",
    );

    el.querySelector<HTMLButtonElement>(".empty-state .app-button")!.click();
    expect(routerPush).toHaveBeenCalledWith("/projects/p1/tasks");
  });

  it("shows the error state and retries the assignment request", async () => {
    let attempts = 0;
    apiMock.mockImplementation(() => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new Error("boom"));
      return Promise.resolve({ assignments: [], total: 0 });
    });

    const el = mountPage(MyRecordsPage);
    await vi.waitFor(() => expect(el.querySelector(".error-state")).not.toBeNull());

    expect(el.querySelector(".error-state")?.textContent).toContain("记录加载失败");
    expect(el.querySelector(".empty-state")).toBeNull();

    el.querySelector<HTMLButtonElement>(".error-state .app-button")!.click();

    await vi.waitFor(() => expect(el.querySelector(".empty-state")).not.toBeNull());
    expect(attempts).toBe(2);
  });
});
