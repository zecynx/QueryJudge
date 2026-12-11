# 运行台焦点轮次一体化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把焦点轮次、健康信号和焦点轮次明细收进一个模块，并让最近草稿、最近轮次、AI 评分员各自独立。

**Architecture:** 只改 Web 运行台：焦点 section 内放焦点卡、健康信号和可懒加载的明细；移除全局“深入分析”，把最近轮次与 AI 评分员改为独立折叠区。后端聚合接口与指标计算不变。

**Tech Stack:** Vue 3 + TypeScript + vue-i18n + Vitest + happy-dom。

**Spec:** `docs/superpowers/specs/2026-12-11-dashboard-focus-module-design.md`

## Global Constraints

- 不新增或修改后端接口；健康信号继续来自 `/api/projects/:id/dashboard`。
- 焦点明细首次展开时才请求 `/api/rounds/:focusId/metrics|qc|routing-report`。
- 管理者与标注员的可见性严格按设计表；标注员的最近轮次默认展开。
- 文案使用中文，跟随现有 `packages/web/src/locales/zh-CN.ts` 结构。
- 沿用现有 `SectionHeader`、`AppButton`、`.advanced-toggle` 等模式，不引入新依赖。

## Review Focus

- 首次进入运行台仍只请求 dashboard 聚合；展开焦点明细才发三个请求。
- 切换项目/重新加载后，焦点明细的展开与已加载状态必须重置，不能显示上一轮数据。
- 管理者的最近轮次与 AI 评分员默认收起；标注员的最近轮次默认展开，且不显示管理区。
- 三个折叠区的 `aria-expanded` 与 `aria-controls` 必须各自正确，互不影响。
- 最近草稿只在存在且不是焦点轮次时出现，并保持在焦点模块之后。

---

### Task 1: 焦点轮次模块整合

**Files:**
- Modify: `packages/web/src/pages/DashboardPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/pages/dashboard.test.ts`

**Interfaces:**
- Consumes: 现有 `DashboardResponse.health`、`focusRound`、`loadFocusSections()`、`loadMetrics()`、`loadQc()`、`loadRouting()`。
- Produces: DOM `#focus-module`、`.dashboard-focus-card`、`#focus-health`、`#focus-details`；状态 `focusDetailsOpen`、`focusDetailsLoaded`；函数 `toggleFocusDetails(): void`。

- [ ] **Step 1: 让测试路由可变，以便验证切换项目时重置**

把 `dashboard.test.ts` 顶部的 `vue-router` mock 改为可写路由：

```ts
const routerMock = vi.hoisted(() => ({
  route: { params: { id: "p1" }, query: {} as Record<string, string> },
  push: vi.fn(),
}));

vi.mock("vue-router", async () => {
  const { reactive } = await import("vue");
  routerMock.route = reactive({ params: { id: "p1" }, query: {} });
  return {
    useRoute: () => routerMock.route,
    useRouter: () => ({ push: routerMock.push, replace: vi.fn() }),
  };
});
```

把现有 `routerMocks.push` 引用统一改为 `routerMock.push`。记录已挂载的 app，并在每个测试后卸载，避免旧组件的路由 watcher 干扰后续断言（`vitest` 导入增加 `afterEach`）：

```ts
import { createApp, type App, type Component } from "vue";
// ...
const mountedApps: Array<{ app: App; el: HTMLElement }> = [];

// mountDashboard 末尾：
mountedApps.push({ app, el });

afterEach(() => {
  for (const { app, el } of mountedApps.splice(0)) {
    app.unmount();
    el.remove();
  }
});
```

在 `beforeEach` 中重置：

```ts
routerMock.route.params.id = "p1";
routerMock.push.mockReset();
```

- [ ] **Step 2: 替换管理者首屏测试**

把 `keeps the manager first screen to focus, health signals and the advanced toggle` 替换为：

```ts
it("keeps the focus round, health signals and focus details in one module", async () => {
  mockApi();
  await mountDashboard(["project_manager"]);

  await vi.waitFor(() => expect(document.body.textContent).toContain("第 2 轮"));

  const focusModule = document.querySelector<HTMLElement>("#focus-module");
  const focusCard = focusModule?.querySelector<HTMLElement>(".dashboard-focus-card");
  expect(focusModule).not.toBeNull();
  expect(focusCard).not.toBeNull();
  expect(metricTile("第二票一致率", focusCard!)).toBeDefined();
  expect(metricTile("黄金题准确率", focusCard!)?.textContent).toContain("50.0%");
  const detailsToggle = findButton("查看这一轮的深入分析");
  expect(detailsToggle).toBeDefined();
  expect(detailsToggle!.getAttribute("aria-expanded")).toBe("false");

  const draftCard = document.querySelector<HTMLElement>(".dashboard-draft-card");
  expect(draftCard).not.toBeNull();
  expect(focusCard!.contains(draftCard!)).toBe(false);
  expect(
    focusCard!.compareDocumentPosition(draftCard!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  const roundsSection = document.querySelector<HTMLElement>("#dashboard-rounds-section");
  expect(roundsSection).not.toBeNull();
  expect(
    draftCard!.compareDocumentPosition(roundsSection!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/dashboard");
  expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/metrics");
  expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/qc");
  expect(apiMock).not.toHaveBeenCalledWith("/api/rounds/r2/routing-report");
  expect(document.body.textContent).not.toContain("AI 独立定稿");
});
```

- [ ] **Step 3: 新增切换项目时关闭并重载焦点明细的测试**

```ts
it("resets focus details when the project route changes", async () => {
  mockApi();
  await mountDashboard(["project_manager"]);
  await vi.waitFor(() => expect(document.body.textContent).toContain("查看这一轮的深入分析"));

  findButton("查看这一轮的深入分析")!.click();
  await vi.waitFor(() => expect(document.querySelector("#focus-details")).not.toBeNull());

  routerMock.route.params.id = "p2";
  await vi.waitFor(() => expect(document.querySelector("#focus-details")).toBeNull());
  expect(apiMock).toHaveBeenCalledWith("/api/projects/p2/dashboard");
  expect(document.body.textContent).not.toContain("AI 独立定稿");
});
```

同时让 `mockApi` 接受 `p1` 与 `p2` 的 dashboard/rounds 路径（测试数据仍用 `DASHBOARD`、`ROUNDS`、`r2`）。

- [ ] **Step 4: 更新现有焦点明细测试**

- 所有 `findButton("深入分析")` 改为 `findButton("查看这一轮的深入分析")`。
- 所有 `#dashboard-advanced` 改为 `#focus-details`。
- `loads the detailed reports only when the manager expands the advanced area` 中删除 `AI 评分员` 断言（它不再是焦点明细的一部分），其余断言保留；展开后断言 `findButton("查看这一轮的深入分析")!.getAttribute("aria-expanded") === "true"`。
- `shows work entry points and recent rounds but no management health to a rater` 中保留“不出现健康信号/深入分析”，并新增 `expect(document.querySelector("#focus-details")).toBeNull()`。

- [ ] **Step 5: 运行测试确认失败**

Run: `pnpm --filter web exec vitest run src/pages/dashboard.test.ts`

Expected: FAIL，找不到 `#focus-module` 或 `查看这一轮的深入分析`。

- [ ] **Step 6: 重命名明细状态**

在 `DashboardPage.vue` 中：

- `advancedOpen` → `focusDetailsOpen`
- `advancedLoaded` → `focusDetailsLoaded`
- `toggleAdvanced()` → `toggleFocusDetails()`
- `load()` 中重置 `focusDetailsOpen` / `focusDetailsLoaded`。

`toggleFocusDetails()` 保持懒加载语义：

```ts
function toggleFocusDetails(): void {
  focusDetailsOpen.value = !focusDetailsOpen.value;
  if (focusDetailsOpen.value && !focusDetailsLoaded.value) {
    focusDetailsLoaded.value = true;
    void loadFocusSections();
  }
}
```

- [ ] **Step 7: 把健康信号和焦点明细移入焦点卡**

在焦点 section 上添加 `id="focus-module"`，给焦点卡添加 `class="dashboard-focus-card"`。

在焦点卡的进度与操作区之后加入：

```vue
<div v-if="canManage" id="focus-health" class="focus-card__health">
  <SectionHeader
    :title="t('page.dashboard.health.title')"
    :description="t('page.dashboard.health.description')"
  />
  <div class="metric-grid health-grid">
    <!-- 现有四个健康 MetricTile 原样迁入 -->
  </div>
</div>

<div v-if="canManage" class="focus-card__details">
  <button
    type="button"
    class="advanced-toggle"
    :aria-expanded="focusDetailsOpen"
    :aria-controls="focusDetailsOpen ? 'focus-details' : undefined"
    @click="toggleFocusDetails"
  >
    <!-- 现有 advanced-toggle__copy 结构；标题/描述改用新文案 -->
  </button>
  <div
    v-if="focusDetailsOpen"
    id="focus-details"
    class="advanced-body focus-card__details-body"
  >
    <!-- 现有“定稿来源”“质量信号”“路由”三个 section 原样迁入 -->
  </div>
</div>
```

删除原来的独立健康 section 和独立 advanced toggle section。

- [ ] **Step 8: 把最近轮次与 AI 评分员移出焦点明细**

- 最近轮次 section 去掉 `v-if="!canManage || advancedOpen"`，改为始终渲染，并加 `id="dashboard-rounds-section"`。
- AI 评分员 section 从 `#dashboard-advanced` 中移出，成为独立 section：`v-if="canManage"`、`id="dashboard-ai-section"`，保留现有 `SectionHeader` 与“管理 AI 评分员”按钮。
- 此时先不添加折叠，最近轮次与 AI 始终可见；Task 2 再加折叠。

- [ ] **Step 9: 更新中文文案**

在 `zh-CN.ts` 的 `page.dashboard` 下：

```ts
focus: {
  // ...
  description: "优先展示评定/仲裁/抓取中的轮次；健康信号与深入分析都针对这一轮",
},
health: {
  title: "健康信号",
  description: "当前焦点轮次的四个关键信号",
},
advanced: {
  title: "查看这一轮的深入分析",
  description: "定稿来源、质量信号与路由",
},
disclosure: {
  expand: "展开",
  collapse: "收起",
},
```

删除不再使用的 `advanced.expand` / `advanced.collapse`；焦点明细按钮改用 `page.dashboard.disclosure.expand|collapse`。

- [ ] **Step 10: 补充卡内分区样式**

在 `DashboardPage.vue` 的 scoped CSS 中新增：

```css
.focus-card__health,
.focus-card__details {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

.focus-card__details-body {
  gap: var(--space-4);
}
```

删除不再使用的 `.advanced-toggle-wrap`。

- [ ] **Step 11: 运行测试确认通过**

Run: `pnpm --filter web exec vitest run src/pages/dashboard.test.ts`

Expected: PASS。

- [ ] **Step 12: 提交**

```bash
git add packages/web/src/pages/DashboardPage.vue packages/web/src/pages/dashboard.test.ts packages/web/src/locales/zh-CN.ts
git commit -m "refactor(web): group focus round signals and details"
```

---

### Task 2: 最近轮次与 AI 评分员独立折叠

**Files:**
- Modify: `packages/web/src/pages/DashboardPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/pages/dashboard.test.ts`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Consumes: Task 1 产出的 `#dashboard-rounds-section`、`#dashboard-ai-section`。
- Produces: 状态 `roundsOpen`、`aiOpen`；DOM `#dashboard-rounds`、`#dashboard-ai`；带 `aria-controls` 的折叠按钮。

- [ ] **Step 1: 新增管理者独立折叠测试**

```ts
it("keeps recent rounds and AI reviewer as independent disclosures", async () => {
  mockApi();
  await mountDashboard(["project_manager"]);
  await vi.waitFor(() => expect(document.body.textContent).toContain("第 2 轮"));

  const roundsToggle = document.querySelector<HTMLButtonElement>(
    'button[aria-controls="dashboard-rounds"]',
  );
  const aiToggle = document.querySelector<HTMLButtonElement>(
    'button[aria-controls="dashboard-ai"]',
  );
  expect(roundsToggle).not.toBeNull();
  expect(aiToggle).not.toBeNull();
  expect(roundsToggle!.getAttribute("aria-expanded")).toBe("false");
  expect(aiToggle!.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector("#dashboard-rounds")).toBeNull();
  expect(document.querySelector("#dashboard-ai")).toBeNull();

  roundsToggle!.click();
  await vi.waitFor(() => expect(document.querySelector("#dashboard-rounds")).not.toBeNull());
  expect(roundsToggle!.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector("#dashboard-ai")).toBeNull();

  aiToggle!.click();
  await vi.waitFor(() => expect(document.querySelector("#dashboard-ai")).not.toBeNull());
  expect(aiToggle!.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector("#dashboard-rounds")).not.toBeNull();
});
```

- [ ] **Step 2: 更新标注员测试**

把现有标注员测试改名为 `opens recent rounds by default for a rater and hides management sections`，并新增：

```ts
expect(document.body.textContent).toContain("第 1 轮");
const roundsToggle = document.querySelector<HTMLButtonElement>(
  'button[aria-controls="dashboard-rounds"]',
);
expect(roundsToggle?.getAttribute("aria-expanded")).toBe("true");
expect(document.querySelector("#dashboard-rounds")).not.toBeNull();
expect(document.querySelector("#dashboard-ai-section")).toBeNull();
expect(document.querySelector("#focus-details")).toBeNull();
```

- [ ] **Step 3: 运行测试确认失败**

Run: `pnpm --filter web exec vitest run src/pages/dashboard.test.ts`

Expected: FAIL，找不到 `aria-controls="dashboard-rounds"` / `dashboard-ai`。

- [ ] **Step 4: 添加折叠状态与角色默认值**

```ts
const roundsOpen = ref(false);
const aiOpen = ref(false);

watch(
  canManage,
  (manager) => {
    roundsOpen.value = !manager;
  },
  { immediate: true },
);
```

在 `load()` 中重置：

```ts
roundsOpen.value = !canManage.value;
aiOpen.value = false;
```

- [ ] **Step 5: 给两个 section 加折叠按钮和内容包裹**

最近轮次 `SectionHeader` 的 `#actions` 放：

```vue
<AppButton
  variant="ghost"
  size="sm"
  aria-controls="dashboard-rounds"
  :aria-expanded="roundsOpen"
  @click="roundsOpen = !roundsOpen"
>
  {{ roundsOpen ? t("page.dashboard.disclosure.collapse") : t("page.dashboard.disclosure.expand") }}
</AppButton>
```

用 `<div v-if="roundsOpen" id="dashboard-rounds">` 包住现有的“列表 + 空状态”。

AI 评分员 `SectionHeader` 的 `#actions` 保留“管理 AI 评分员”按钮，再并列一个同样模式的按钮：

```vue
<AppButton
  variant="ghost"
  size="sm"
  aria-controls="dashboard-ai"
  :aria-expanded="aiOpen"
  @click="aiOpen = !aiOpen"
>
  {{ aiOpen ? t("page.dashboard.disclosure.collapse") : t("page.dashboard.disclosure.expand") }}
</AppButton>
```

`ai-strip` 用 `<div v-if="aiOpen" id="dashboard-ai" class="ai-strip">` 包裹。

- [ ] **Step 6: 运行测试确认通过**

Run: `pnpm --filter web exec vitest run src/pages/dashboard.test.ts`

Expected: PASS。

- [ ] **Step 7: 更新 CHANGELOG**

在 `[Unreleased]` 的“### 运行台”下追加：

```md
- 运行台把焦点轮次、健康信号与焦点明细收进同一模块；最近草稿、最近轮次、AI 评分员各自独立，最近轮次与 AI 评分员改为独立折叠区
```

- [ ] **Step 8: 提交**

```bash
git add packages/web/src/pages/DashboardPage.vue packages/web/src/pages/dashboard.test.ts packages/web/src/locales/zh-CN.ts CHANGELOG.md
git commit -m "refactor(web): split dashboard sections into independent disclosures"
```

---

### Task 3: 全量验证

**Files:** 无新增；仅在发现问题时回到对应文件修正。

- [ ] **Step 1: 运行 Web 全量测试**

Run: `pnpm --filter web test`

Expected: 全部 PASS。

- [ ] **Step 2: 运行 Web 构建**

Run: `pnpm --filter web build`

Expected: 构建成功，无 TypeScript/Vite 错误。

- [ ] **Step 3: 浏览器走查**

启动本地 demo 后检查：

- 管理者：焦点模块内依次是进度、健康信号、深入分析入口；最近草稿在焦点模块之后；最近轮次与 AI 评分员各自折叠且默认收起。
- 标注员：焦点卡、待办入口、默认展开的最近轮次；不出现健康信号、草稿、焦点明细、AI 评分员。
- 展开焦点明细后只请求焦点轮次的 metrics / qc / routing-report；收起再展开不重复请求。
