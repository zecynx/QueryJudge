# AI 优先 UI（P0 + P1）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立 QueryJudge 自有 UI 组件层与深色设计系统，并用它重做 AI 优先的核心 5 个面（运行台、新轮次、轮次运行台、AI 评分员、协同工作台），全程不改后端。

**Architecture:** 新增 `packages/web/src/ui` 作为唯一页面组件入口：`primitives` 包装 Element Plus，`patterns` 承载业务模式。页面逐步改为只从 `../ui` 导入。深色主题挂在登录后应用的 `html.dark`，Landing 暂保持浅色。核心页面复用现有 API 与 store，只重组展示层。

**Tech Stack:** Vue 3.5、TypeScript、Vite 7、Pinia、vue-i18n、Element Plus 2.10、Vitest 4。

**Spec:** `docs/superpowers/specs/2026-12-04-ai-first-ui-design.md`

## Global Constraints

- **零后端改动**：不修改 `packages/worker`、D1 schema、API 响应、判定/仲裁/校准语义。
- 不改路由路径（只改 `/projects/:id` 的 redirect 目标），避免深链失效。
- 不改 i18n key 结构；新增文案先落 `zh-CN.ts`，现有测试保持绿。
- 术语：禁用「评审」「推翻」「打分」「金标题库」；「评分」仅用于角色名「AI 评分员 / LLM 评分员」。
- 相关度 0–3 用灰/橙/黄/绿热力刻度；靛蓝只做交互与 AI 标识；状态色只做系统状态。
- 圆角 0；正文对比度 ≥ 4.5:1；尊重 `prefers-reduced-motion`。
- 页面只从 `../ui` 导入组件；`ui/primitives` 是唯一允许 import `element-plus` 的层。
- 每完成一个任务：`pnpm --filter web test` 全绿，再 commit。

## Review Focus

1. **盲态**：标注员提交前不得看到 AI 票、另一人票、最终标签；TaskShell 不显示 golden/resample/轮次。
2. **失败降级**：运行台/轮次详情任一接口失败只降级该分区，不整页空白。
3. **深色可读性**：旧页面硬编码的浅色在 `html.dark` 下不能变成白底白字。
4. **键盘**：0–3 判分、Esc 关闭弹层、Tab 顺序不因新组件回退。
5. **窄屏**：1280/1440/1512 下评分按钮不换行；<960 才 2×2/单列。

---

### Task 1: 设计 tokens、字体与深色作用域

**Files:**
- Create: `packages/web/src/ui/tokens.css`
- Create: `packages/web/src/ui/theme.css`
- Modify: `packages/web/src/main.ts`
- Modify: `packages/web/src/components/AppLayout.vue`
- Modify: `packages/web/index.html`
- Modify: `packages/web/package.json`
- Test: `packages/web/src/components/AppLayout.theme.test.ts`

**Interfaces:**
- Produces: `html.dark` 作用域；CSS 变量 `--bg/--surface/--surface-raised/--line/--text/--text-muted/--accent/--grade-0..3`；Element Plus 暗色变量覆盖。
- Consumes: 无。

- [ ] **Step 1: Write the failing test**

`AppLayout.theme.test.ts`：用 `createApp(AppLayout)` 挂载到 `document.body`，断言 `document.documentElement.classList.contains("dark")`；卸载后断言不含。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/components/AppLayout.theme.test.ts`
Expected: FAIL（`dark` class 从未添加）。

- [ ] **Step 3: Implement**

- `ui/tokens.css`：`:root` 保留 Landing 浅色变量（`--paper/--ink/--line/--font-mono` + 现有 grade）；`html.dark` 写入设计文档 6.2 的深色 tokens，并把 `--paper/--ink/--line` 映射到深色值。
- `ui/theme.css`：`html.dark` 下覆盖 `--el-color-primary`、`--el-bg-color`、`--el-text-color-primary`、`--el-border-color`、`--el-fill-color-blank`、`--el-border-radius-base: 0`。
- `main.ts`：import `./ui/tokens.css` 与 `./ui/theme.css`；import `@fontsource/inter/400.css`、`500.css`、`600.css`、`700.css`、`@fontsource/ibm-plex-mono/500.css`、`600.css`。
- `package.json`：加 `@fontsource/inter`、`@fontsource/ibm-plex-mono`。
- `index.html`：删 Google Fonts 三条 link。
- `AppLayout.vue`：`onMounted` 添加 `document.documentElement.classList.add("dark")`；`onBeforeUnmount` 移除。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/components/AppLayout.theme.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/ui/tokens.css packages/web/src/ui/theme.css packages/web/src/main.ts packages/web/src/components/AppLayout.vue packages/web/index.html packages/web/package.json packages/web/src/components/AppLayout.theme.test.ts pnpm-lock.yaml
git commit -m "feat(web): add dark design tokens and scoped theme"
```

---

### Task 2: UI primitives 第一批

**Files:**
- Create: `packages/web/src/ui/primitives/AppButton.vue`
- Create: `packages/web/src/ui/primitives/AppInput.vue`
- Create: `packages/web/src/ui/primitives/AppSelect.vue`
- Create: `packages/web/src/ui/primitives/AppDialog.vue`
- Create: `packages/web/src/ui/primitives/AppTabs.vue`
- Create: `packages/web/src/ui/primitives/AppTag.vue`
- Create: `packages/web/src/ui/primitives/AppProgress.vue`
- Create: `packages/web/src/ui/primitives/AppSkeleton.vue`
- Create: `packages/web/src/ui/index.ts`
- Test: `packages/web/src/ui/primitives/primitives.test.ts`

**Interfaces:**
- `AppButton`: `variant?: "primary"|"secondary"|"ghost"|"danger"`、`size?: "sm"|"md"`、`loading?`、`disabled?`、`type?: "button"|"submit"`；emit `click`。
- `AppInput`: `modelValue: string`、`placeholder?`、`type?: "text"|"password"`、`disabled?`、`maxlength?`；emit `update:modelValue`。
- `AppSelect`: `modelValue: string | string[]`、`options: { value: string; label: string; disabled?: boolean }[]`、`placeholder?`、`multiple?`、`disabled?`；emit `update:modelValue`。
- `AppDialog`: `modelValue: boolean`、`title: string`、`width?: string`；emit `update:modelValue`；slots default/footer。
- `AppTabs`: `modelValue: string`、`items: { key: string; label: string }[]`；emit `update:modelValue`。
- `AppTag`: `tone?: "neutral"|"accent"|"success"|"warning"|"danger"`、`size?: "sm"|"md"`。
- `AppProgress`: `value: number`、`tone?: "accent"|"success"|"warning"|"danger"`、`showLabel?: boolean`。
- `AppSkeleton`: `rows?: number`、`height?: number`。
- `ui/index.ts` 统一 re-export。

- [ ] **Step 1: Write the failing test**

`primitives.test.ts` 至少断言：
- AppButton `variant="primary"` 渲染 `.app-button--primary` 且点击 emit。
- AppTag `tone="warning"` 渲染 `.app-tag--warning`。
- AppDialog `modelValue=true` 渲染标题；点关闭 emit `update:modelValue(false)`。
- AppTabs 点击第二项 emit `update:modelValue("b")`。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/ui/primitives/primitives.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: Implement**

每个组件用 `<script setup lang="ts">`；内部包 `el-button/el-input/el-select/el-dialog/el-tabs/el-tag/el-progress/el-skeleton`。所有组件加根 class，便于测试与主题覆盖。`ui/index.ts` 只 re-export，不写逻辑。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/ui/primitives/primitives.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/ui
git commit -m "feat(web): add first UI primitive layer"
```

---

### Task 3: UI patterns 第一批（数据展示）

**Files:**
- Create: `packages/web/src/ui/patterns/PageHeader.vue`
- Create: `packages/web/src/ui/patterns/SectionHeader.vue`
- Create: `packages/web/src/ui/patterns/MetricTile.vue`
- Create: `packages/web/src/ui/patterns/StatusBadge.vue`
- Create: `packages/web/src/ui/patterns/GradeBadge.vue`
- Create: `packages/web/src/ui/patterns/CoverageBar.vue`
- Create: `packages/web/src/ui/patterns/CascadeFunnel.vue`
- Create: `packages/web/src/ui/patterns/EmptyState.vue`
- Create: `packages/web/src/ui/patterns/ErrorState.vue`
- Modify: `packages/web/src/ui/index.ts`
- Test: `packages/web/src/ui/patterns/dataPatterns.test.ts`

**Interfaces:**
- `PageHeader`: `title: string`、`subtitle?: string`；slots `meta`、`actions`。
- `SectionHeader`: `title: string`、`description?: string`；slot `actions`。
- `MetricTile`: `label: string`、`value: string | number`、`hint?: string`、`tone?: "default"|"success"|"warning"|"danger"`。
- `StatusBadge`: `label: string`、`tone?: "neutral"|"accent"|"success"|"warning"|"danger"`。
- `GradeBadge`: `grade: number`、`max: number`。
- `CoverageBar`: `segments: { key: string; label: string; count: number; tone?: "neutral"|"accent"|"grade-0"|"grade-1"|"grade-2"|"grade-3" }[]`；导出纯函数 `coveragePercent(count, total): number`。
- `CascadeFunnel`: `stages: { key: string; label: string; count: number; detail?: string }[]`；导出纯函数 `funnelWidth(count, max): string`。
- `EmptyState`: `title: string`、`description?: string`；slot `actions`。
- `ErrorState`: `title: string`、`description?: string`、`retryLabel?: string`；emit `retry`。

- [ ] **Step 1: Write the failing test**

断言：
- `coveragePercent(25, 100) === 25`；`coveragePercent(0, 0) === 0`。
- `funnelWidth(50, 100) === "50%"`；`funnelWidth(0, 0) === "0%"`。
- `GradeBadge grade=3 max=3` 渲染 `3/3` 且带 `grade-3` class。
- `ErrorState` 点击重试 emit `retry`。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/ui/patterns/dataPatterns.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

用 tokens；`CoverageBar` 用 `flex` 堆叠并按百分比宽度；`CascadeFunnel` 每行 label + 比例条 + count/detail。颜色只从 `--grade-*`、`--accent`、`--line` 取。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/ui/patterns/dataPatterns.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/ui/patterns packages/web/src/ui/index.ts
git commit -m "feat(web): add data display UI patterns"
```

---

### Task 4: UI patterns 第二批（任务与模式）

**Files:**
- Create: `packages/web/src/ui/patterns/ModeCard.vue`
- Create: `packages/web/src/ui/patterns/DataTable.vue`
- Create: `packages/web/src/ui/patterns/TaskShell.vue`
- Create: `packages/web/src/ui/patterns/QueryProductCard.vue`
- Create: `packages/web/src/ui/patterns/GradeScale.vue`
- Modify: `packages/web/src/ui/index.ts`
- Test: `packages/web/src/ui/patterns/taskPatterns.test.ts`

**Interfaces:**
- `ModeCard`: `mode: "llm_cascade"|"llm_panel"|"human_llm"|"human"`、`title: string`、`description: string`、`meta: { label: string; value: string }[]`、`selected: boolean`、`disabled?: boolean`、`disabledReason?: string`；emit `select`。
- `DataTable`: `columns: { key: string; label: string; width?: string | number; align?: "left"|"right"|"center"; mono?: boolean }[]`、`rows: Record<string, unknown>[]`、`loading?: boolean`、`emptyText?: string`；slot `cell-<key>`。
- `TaskShell`: `kind: "rating"|"arbitration"`、`completed: number`、`total?: number`；slots `default`、`header`、`footer`。
- `QueryProductCard`: `queryText: string`、`product: { title: string; category: string | null; image_url: string | null; price: number | null; attrs: Record<string, unknown> | null } | null`。
- `GradeScale`: `modelValue: number | null`、`levels: number`、`disabled?: boolean`；emit `update:modelValue`；不处理全局键盘（保留在 GradingPanel）。

- [ ] **Step 1: Write the failing test**

断言：
- ModeCard 点击 emit `select("llm_cascade")`；`disabled=true` 时点击不 emit 且渲染 disabledReason。
- GradeScale `levels=4` 渲染 4 个按钮；点第 3 个 emit `update:modelValue(3)`。
- TaskShell 渲染 kind 文案与 `completed` 计数，默认 slot 内容出现。
- QueryProductCard 图片失败时显示回退文案，不抛错。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/ui/patterns/taskPatterns.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

`DataTable` 内部用 `el-table`，列用 `el-table-column` + `#default` 渲染 `cell-<key>` slot 或纯文本；`mono` 加 `font-mono`。`TaskShell` 顶部显示「标注/仲裁」+ 完成数；不接收轮次/golden。`ModeCard` 用 button 语义，禁用时 `aria-disabled`。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/ui/patterns/taskPatterns.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/ui/patterns packages/web/src/ui/index.ts
git commit -m "feat(web): add task and mode UI patterns"
```

---

### Task 5: AppLayout、导航与项目首页路由

**Files:**
- Modify: `packages/web/src/utils/nav.ts`
- Modify: `packages/web/src/utils/nav.test.ts`
- Modify: `packages/web/src/router.ts`
- Modify: `packages/web/src/router.test.ts`
- Modify: `packages/web/src/components/AppLayout.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Create: `packages/web/scripts/check-ui-imports.mjs`
- Modify: `packages/web/package.json`

**Interfaces:**
- `buildNavSections(roles, projectId)` 返回分组：`work`（运行）、`data`（资产）、`ai`、`settings`。
- 运行台 item key `dashboard`，path `/projects/:id`。
- 项目首页 `/projects/:id` 指向新 `DashboardPage`（Task 6 创建；本任务先建占位组件，避免路由断）。
- `check:ui-imports` 脚本输出仍直接 import `element-plus` 的页面清单。

- [ ] **Step 1: Write the failing test**

更新 `nav.test.ts`：
- rater：`["dashboard","rating","rounds","myRecords","exam","queries"]`。
- arbitrator：`["dashboard","arbitration","rounds","queries"]`。
- PM：包含 `dashboard, arbitration, rounds, exam, querySets, queries, golden, searchSources, llm, performance, projectManage`，且 `ai` 分组含 `llm`。
- `dashboard` path 为 `/projects/p1`。

更新 `router.test.ts`：`/projects/p1` 不再 redirect 到 `/rounds`，而是渲染 `DashboardPage`。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/utils/nav.test.ts src/router.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

- `nav.ts` 按设计 7.1 重排；`navLlm` 文案改「AI 评分员」。
- `router.ts`：`projects/:id` 用 `DashboardPage`；`resolveProjectHome("home")` 一律返回 `/projects/:id`；保留 `/rounds`。
- 创建临时 `pages/DashboardPage.vue`（`<div>运行台</div>`），Task 6 替换。
- `AppLayout.vue`：页头主操作「新建评测」跳 `/rounds`（带 query `?create=1` 可选；P1 先只跳列表）；侧栏用新分组。
- `check-ui-imports.mjs`：递归 `src/pages`、`src/components`，匹配 `from "element-plus"` 或 `from 'element-plus'`，打印相对路径；`process.exitCode = 0`。
- `package.json` 加 `"check:ui-imports": "node scripts/check-ui-imports.mjs"`。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/utils/nav.test.ts src/router.test.ts && pnpm --filter web check:ui-imports`
Expected: PASS；脚本输出迁移清单（P0 允许非空）。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/utils/nav.ts packages/web/src/utils/nav.test.ts packages/web/src/router.ts packages/web/src/router.test.ts packages/web/src/components/AppLayout.vue packages/web/src/pages/DashboardPage.vue packages/web/src/locales/zh-CN.ts packages/web/scripts/check-ui-imports.mjs packages/web/package.json
git commit -m "feat(web): restructure navigation around AI-first workbench"
```

---

### Task 6: 运行台（DashboardPage）

**Files:**
- Create: `packages/web/src/pages/DashboardPage.vue`
- Create: `packages/web/src/utils/dashboard.ts`
- Create: `packages/web/src/utils/dashboard.test.ts`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/pages/dashboard.test.ts`

**Interfaces:**
- `utils/dashboard.ts`：
  - `pickFocusRound(rounds: RoundSummary[]): RoundSummary | null`（优先 `status !== "done"`，否则最近 `createdAt`）。
  - `coverageKpis(coverage: Coverage | null): { aiOnly: number; aiInvolved: number; humanInvolved: number; arbitration: number; reused: number }`。
  - `roundModeLabel(mode: string): "llm_cascade"|"llm_panel"|"human_llm"|"human"`。
- `DashboardPage` 消费：`/api/projects/:id/rounds`、焦点轮的 `/api/rounds/:id/metrics`、`/api/rounds/:id/qc`、`/api/rounds/:id/routing-report`、`/api/projects/:id/llm-configs`。
- 角色：rater/arbitrator 只看焦点轮 + 最近 5 轮 + 待办入口；PM/admin 额外看 KPI/漏斗/质量信号。

- [ ] **Step 1: Write the failing test**

- `dashboard.test.ts`：`pickFocusRound` 选进行中；无进行中选最近；`coverageKpis` 映射正确；`coverageKpis(null)` 全 0。
- `dashboard.test.ts`（页面）：mock API，PM 视角渲染「AI 独立定稿」与焦点轮名称；rater 视角不渲染 KPI，渲染「去标注」；metrics 失败时显示分区错误但轮次名称仍在。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/utils/dashboard.test.ts src/pages/dashboard.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

页面结构：`PageHeader` + 焦点轮 hero（状态、模式、进度、主操作）+ 最近 5 轮列表 + 管理 KPI/coverage + 质量信号。用 `Promise.allSettled` 并行取数；每个分区独立 loading/error。空项目显示 `EmptyState`「新建评测轮次」。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/utils/dashboard.test.ts src/pages/dashboard.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/pages/DashboardPage.vue packages/web/src/utils/dashboard.ts packages/web/src/utils/dashboard.test.ts packages/web/src/pages/dashboard.test.ts packages/web/src/locales/zh-CN.ts
git commit -m "feat(web): add AI-first project run dashboard"
```

---

### Task 7: 新轮次判定模式改为能力卡

**Files:**
- Create: `packages/web/src/utils/judgingModes.ts`
- Create: `packages/web/src/utils/judgingModes.test.ts`
- Modify: `packages/web/src/components/RoundCreateWizard.vue`
- Modify: `packages/web/src/components/RoundCreateWizard.test.ts`
- Modify: `packages/web/src/locales/zh-CN.ts`

**Interfaces:**
- `JUDGING_MODES` 顺序：`llm_cascade`、`llm_panel`、`human_llm`、`human`。
- `modeMeta(mode)`：`{ titleKey: string; descKey: string; humanLoadKey: string; suitableKey: string }`。
- `defaultJudgingMode(enabledConfigCount: number): JudgingMode`：`>=2` 返回 `llm_cascade`，否则 `human`。
- `estimateHumanJudgments(mode, pairCount): number`：`human: pairCount*2`、`human_llm: pairCount`、其余 `0`。

- [ ] **Step 1: Write the failing test**

- `judgingModes.test.ts`：顺序、默认值、估算值。
- `RoundCreateWizard.test.ts`：有 2 个启用配置时，判定步骤默认选中 `llm_cascade`；提交 `judging.mode === "llm_cascade"`；只有 1 个配置时默认 `human` 且级联卡 disabled。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/utils/judgingModes.test.ts src/components/RoundCreateWizard.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

- 判定步骤用 4 个 `ModeCard` 替换 radio；卡内展示人力/成本/场景/校准。
- 默认值按 `defaultJudgingMode(enabledLlmConfigs.length)`。
- 保留现有步骤顺序与提交 payload；级联字段仍用原 select/input，放在选中卡下方。
- 估算人工量：搜索源 = `querySet.member_count * top_n`；文件 = 解析后有效行数；未知显示「创建后计算」。
- i18n 新增 `modeCascadeTitle/modeCascadeDesc/...`，不改旧 key。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/utils/judgingModes.test.ts src/components/RoundCreateWizard.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/utils/judgingModes.ts packages/web/src/utils/judgingModes.test.ts packages/web/src/components/RoundCreateWizard.vue packages/web/src/components/RoundCreateWizard.test.ts packages/web/src/locales/zh-CN.ts
git commit -m "feat(web): make AI cascade the default judging mode"
```

---

### Task 8: 轮次运行台（RoundDetailPage）

**Files:**
- Modify: `packages/web/src/pages/RoundDetailPage.vue`
- Create: `packages/web/src/utils/roundKpis.ts`
- Create: `packages/web/src/utils/roundKpis.test.ts`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/pages/roundDetail.test.ts`

**Interfaces:**
- `roundKpis(coverage, routing, qc)` 返回 `{ aiOnly, aiInvolved, humanInvolved, arbitration, reused, tokenSavings }`；缺失值 `null`/0 不伪造。
- 页面读取 `progress`、`metrics`、`qc`、`routing-report`；按「概览 / 质量 / 指标 / 路由」分 Tab。
- 概览：hero + KPI + `CascadeFunnel`；质量：`QcPanel` + `InvalidationQueue`；指标：`RoundReport` + `RoundCompare`；路由：`RoutingReportCard`。

- [ ] **Step 1: Write the failing test**

- `roundKpis.test.ts`：映射 coverage 五桶；routing 缺失时 `tokenSavings=null`；不把 reused 算进 aiOnly。
- `roundDetail.test.ts`：mock API，页面渲染「概览」与「AI 独立定稿」；切换「路由」后渲染 routing 内容；metrics 失败时概览仍显示进度。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/utils/roundKpis.test.ts src/pages/roundDetail.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

重排模板为 `PageHeader` + `AppTabs`；保留现有 fetch/poll/actions/fallback dialog 逻辑。把现有 `RoundReport/QcPanel/RoutingReportCard/RoundCompare/InvalidationQueue` 放进对应 Tab。删除 `max-width: 860px`，改为内容区 1200–1440。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/utils/roundKpis.test.ts src/pages/roundDetail.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/pages/RoundDetailPage.vue packages/web/src/utils/roundKpis.ts packages/web/src/utils/roundKpis.test.ts packages/web/src/pages/roundDetail.test.ts packages/web/src/locales/zh-CN.ts
git commit -m "feat(web): turn round detail into AI run workbench"
```

---

### Task 9: AI 评分员（LlmConfigsPage）

**Files:**
- Modify: `packages/web/src/pages/LlmConfigsPage.vue`
- Create: `packages/web/src/utils/llmRoster.ts`
- Create: `packages/web/src/utils/llmRoster.test.ts`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/pages/llmRoster.test.ts`

**Interfaces:**
- `latestRunByConfig(runs): Record<string, CalibrationRun | undefined>`（按 `created_at` 取最新）。
- `gateLabel(run): "通过"|"未通过"|"无数据"`。
- 页面顶部改为 roster：每个配置一行/卡，显示 provider/model、启用、最近 accuracy/κ/ECE、门禁、操作（校准/试标/停用/编辑）。
- 校准明细保留在下方或抽屉；空状态给「新建评分员 + 去黄金题库」。

- [ ] **Step 1: Write the failing test**

- `llmRoster.test.ts`：最新 run 选择正确；无 run 返回 undefined；gate 映射。
- `llmRoster.test.ts`（页面）：mock API，渲染配置名与「未通过/无数据」；空列表渲染空状态；点击停用仍调用原 toggle。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/utils/llmRoster.test.ts src/pages/llmRoster.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

保留现有 dialog/test/calibration 逻辑；只替换顶部表格与校准表布局为 `PageHeader` + roster cards + `DataTable` 校准记录。删除/收起重复标题。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/utils/llmRoster.test.ts src/pages/llmRoster.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/pages/LlmConfigsPage.vue packages/web/src/utils/llmRoster.ts packages/web/src/utils/llmRoster.test.ts packages/web/src/pages/llmRoster.test.ts packages/web/src/locales/zh-CN.ts
git commit -m "feat(web): turn LLM configs into AI judge roster"
```

---

### Task 10: 协同工作台（标注 + 仲裁）

**Files:**
- Modify: `packages/web/src/components/GradingPanel.vue`
- Modify: `packages/web/src/pages/RatingPage.vue`
- Modify: `packages/web/src/pages/ArbitrationPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/components/gradingPanel.test.ts`

**Interfaces:**
- `GradingPanel` 内部改用 `GradeScale` 与 `QueryProductCard`；保留 `taskKey/queryText/product/levels/submitting/requireReason/errorText` props 与 `submit` emit。
- `RatingPage` 外层用 `TaskShell kind="rating" :completed="sessionCount"`；提交成功后 `sessionCount++`，不清零。
- `ArbitrationPage` 外层用 `TaskShell kind="arbitration"`；两张匿名 ballot 用 `SectionHeader` 包裹。
- 不显示轮次/golden/resample/AI 票。

- [ ] **Step 1: Write the failing test**

- `gradingPanel.test.ts`：`levels=4` 渲染 4 个 GradeScale 按钮；点 0 且 `requireReason=true` 时提交按钮禁用；输入理由后可提交 emit `(0, "理由")`；数字键 2 选中 2。
- 现有 `deskRetry.test.ts` 保持通过。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web exec vitest run src/components/gradingPanel.test.ts`
Expected: FAIL。

- [ ] **Step 3: Implement**

- `GradingPanel` 的 query/product 卡换成 `QueryProductCard`；grade 按钮换成 `GradeScale`；键盘监听保留。
- `RatingPage` 用 `TaskShell` 包住现有 `GradingPanel`，页面标题/进度条移除或收进 shell。
- `ArbitrationPage` 用 `TaskShell` 包住现有三块（query/product/ballots/终裁）；样式改用 tokens。
- 评分按钮网格：`grid-template-columns: repeat(4, 1fr)`；`@media (max-width: 720px)` 改 2 列。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web exec vitest run src/components/gradingPanel.test.ts src/pages/deskRetry.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/components/GradingPanel.vue packages/web/src/pages/RatingPage.vue packages/web/src/pages/ArbitrationPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/components/gradingPanel.test.ts
git commit -m "feat(web): unify rating and arbitration task shell"
```

---

### Task 11: 收口验证

**Files:**
- Modify: `packages/web/src/ui/index.ts`（补齐 export）
- Modify: `docs/superpowers/specs/2026-12-04-ai-first-ui-design.md`（如实现中调整了口径）
- Test: 全量

- [ ] **Step 1: Run the full suite**

Run: `pnpm --filter web test`
Expected: 全部通过。

- [ ] **Step 2: Run the build**

Run: `pnpm --filter web build`
Expected: 成功；记录 JS/CSS 体积，JS gzip 增幅 ≤10%。

- [ ] **Step 3: Run migration guard**

Run: `pnpm --filter web check:ui-imports`
Expected: 核心 5 面（DashboardPage、RoundCreateWizard、RoundDetailPage、LlmConfigsPage、RatingPage/ArbitrationPage）不在清单中。

- [ ] **Step 4: Manual visual/a11y check**

在本地起 `pnpm --filter worker dev` + `pnpm --filter web dev`，用 demo 账号走查：
- 1440/1512 下评分按钮 4 列不换行；<960 变 2 列。
- Tab 键可达所有主操作；Esc 关弹层。
- 旧页面在 `html.dark` 下无白底白字。
- 标注员提交前看不到 AI/对方票。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "chore(web): verify AI-first UI P0+P1"
```

---

## Self-Review

- **Spec coverage:** 设计文档 6（视觉）、7（IA）、8（AI 表达）、9（组件库）、10（页面顺序）、11（状态）均有对应任务；P2/P3 明确不在本计划。
- **Placeholder scan:** 无 TBD；未知值按设计文档显示「—/创建后计算」，不伪造。
- **Type consistency:** `JudgingMode` 复用现有类型；`coverage` 键与 worker `metrics.ts` 一致（`reused/human_agreed/human_llm/llm/arbitration`）；`routing-report` 字段沿用 `token_savings/triggers/escalated`。
- **Review Focus tests:** 盲态由 Task 10 的“不渲染轮次/golden”断言覆盖；失败降级由 Task 6/8 的分区错误测试覆盖；深色可读性由 Task 1 + 手工走查覆盖；键盘由 Task 4/10 覆盖；窄屏由 Task 10 的网格规则 + 手工走查覆盖。
