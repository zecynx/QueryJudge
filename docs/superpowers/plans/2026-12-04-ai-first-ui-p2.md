# AI 优先 UI（P2）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 P0/P1 之后的其余产品页面迁移到 `src/ui` 组件层与深色设计系统，缩小迁移守卫的 staged 清单，并保持所有现有行为与测试。

**Architecture:** 先补齐 P2 需要的表单/筛选/分页 primitives 与 patterns；每个页面批次只重组展示层，不改 API、store、路由或判定语义。复杂表单继续用 Element Plus 行为层，但通过 `ui` 包装；页面不再直接写 `<el-*>` 标签。

**Tech Stack:** Vue 3.5、TypeScript、Vite 7、Pinia、vue-i18n、Element Plus 2.10、Vitest 4。

**Spec:** `docs/superpowers/specs/2026-12-04-ai-first-ui-design.md`

## Global Constraints

- 前端 only；不改 `packages/worker`、D1、API。
- 页面只从 `../ui` 导入组件；`ui/primitives` 是唯一允许 import `element-plus` 的层（`ui/form.ts`、`ui/feedback.ts` 例外）。
- 深色主题：纸墨底、靛蓝交互、相关度 0–3 热力；状态色只做系统状态。
- 术语禁用「评审」「推翻」「打分」；「评分」仅角色名。
- 保留现有 i18n key、路由、API 调用、错误码、权限门禁、盲态。
- 每个任务：全量 `pnpm --filter web test` 绿 + `pnpm --filter web build` 成功 + commit。
- 不新增后端能力；不伪造指标。

## Review Focus

1. 旧页面在 `html.dark` 下无白底白字/低对比度。
2. 表格在 1280/1440 能读关键列；宽表可横向滚动且首列/姓名固定。
3. 表单错误、空态、加载、403 不因重构丢失。
4. 分页/筛选/搜索行为与原页面一致。
5. 迁移守卫的 staged 清单只减不增。

---

### Task 1: P2 表单/筛选/分页 primitives

**Files:**
- Create: `packages/web/src/ui/primitives/AppForm.vue`
- Create: `packages/web/src/ui/primitives/AppFormItem.vue`
- Create: `packages/web/src/ui/primitives/AppTextarea.vue`
- Create: `packages/web/src/ui/primitives/AppSwitch.vue`
- Create: `packages/web/src/ui/primitives/AppCheckbox.vue`
- Create: `packages/web/src/ui/primitives/AppDatePicker.vue`
- Create: `packages/web/src/ui/primitives/AppPagination.vue`
- Create: `packages/web/src/ui/primitives/AppAlert.vue`
- Create: `packages/web/src/ui/patterns/FilterBar.vue`
- Modify: `packages/web/src/ui/primitives/AppInput.vue`（`clearable`、`showPassword`、`autocomplete`）
- Modify: `packages/web/src/ui/primitives/AppSelect.vue`（`filterable`、`allowCreate`、`clearable`）
- Modify: `packages/web/src/ui/index.ts`
- Test: `packages/web/src/ui/primitives/formPrimitives.test.ts`

**Interfaces:**
- `AppForm`: `model: Record<string, unknown>`、`rules?`、`labelPosition?: "top" | "left"`；expose `validate()`、`resetFields()`。
- `AppFormItem`: `label?`、`prop?`、`error?`；slot default。
- `AppTextarea`: `modelValue: string`、`rows?`、`maxlength?`、`placeholder?`；emit update。
- `AppSwitch`: `modelValue: boolean`、`disabled?`、`loading?`；emit update。
- `AppCheckbox`: `modelValue: boolean`、`label?`、`disabled?`；emit update。
- `AppDatePicker`: `modelValue: [Date, Date] | null`、`type?: "daterange"`、`startPlaceholder?`、`endPlaceholder?`；emit update。
- `AppPagination`: `currentPage: number`、`pageSize: number`、`total: number`；emit `update:currentPage`、`update:pageSize`。
- `AppAlert`: `type?: "success" | "warning" | "error" | "info"`、`title: string`、`closable?`；slot default/actions。
- `FilterBar`: slot default（inputs/selects） + `actions`。

- [ ] **Step 1: Write the failing test** — mount each primitive, assert root class, model update emit, pagination emits, FilterBar slots render.
- [ ] **Step 2: Run to fail** — `pnpm --filter web exec vitest run src/ui/primitives/formPrimitives.test.ts`
- [ ] **Step 3: Implement** — wrap Element Plus behavior; use tokens; root classes.
- [ ] **Step 4: Run tests** — focused + full `pnpm --filter web test` + build.
- [ ] **Step 5: Commit** — `feat(web): add P2 form and filter primitives`.

---

### Task 2: 查询库 + 查询集

**Files:**
- Modify: `packages/web/src/pages/QueriesPage.vue`
- Modify: `packages/web/src/components/QueryImportDialog.vue`
- Modify: `packages/web/src/pages/QuerySetsPage.vue`
- Modify: `packages/web/src/components/QuerySetWizardDialog.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Tests: existing `queryResults.test.ts`、`querySetWizard.test.ts` 保持绿；新增 `pagestyles.test.ts` 可选。

**Interfaces:**
- 页面使用 `PageHeader`、`FilterBar`、`DataTable`、`AppPagination`、`EmptyState`、`ErrorState`、`AppDialog`、`AppForm`/`AppFormItem`、`AppInput`、`AppSelect`、`AppButton`。
- 不改变分页 API（limit/offset）、导入/向导 payload、错误提示、权限门禁。

- [ ] **Step 1: 读现有测试与页面结构**，列出必须保留的 class/文案/emit。
- [ ] **Step 2: 先改一个页面（Queries）并跑 `queryResults.test.ts`**，确认分页/钻取/权限不变。
- [ ] **Step 3: 迁移 QueryImportDialog / QuerySets / QuerySetWizardDialog**，保留预览、去重、导入、向导提交行为。
- [ ] **Step 4: 全量测试 + build + `check:ui-imports`**（本批页面不再出现直接 EP import；模板标签尽量清零）。
- [ ] **Step 5: Commit** — `feat(web): restyle query library and query sets`.

---

### Task 3: 黄金题库 + 搜索源

**Files:**
- Modify: `packages/web/src/pages/GoldenBankPage.vue`
- Modify: `packages/web/src/pages/SearchSourcesPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Tests: 保留现有 golden/search source 相关测试；新增空态/错误态断言。

**Interfaces:**
- 使用 `PageHeader`、`FilterBar`、`DataTable`、`AppDialog`、`AppForm`、`AppInput`、`AppSelect`、`AppTextarea`、`AppButton`、`EmptyState`、`ErrorState`。
- 搜索源的模板预填、连接测试结果、凭证脱敏、错误分类文案不变。
- 黄金题的新增/启用/停用、校准入口、题目表格行为不变。

- [ ] **Step 1: 迁移 GoldenBank**，跑现有测试；确保新增/启停/空态可用。
- [ ] **Step 2: 迁移 SearchSources**，保留 `request_tpl`/`response_map` 表单、测试连接、脱敏占位。
- [ ] **Step 3: 全量测试 + build + guard**。
- [ ] **Step 4: Commit** — `feat(web): restyle golden bank and search sources`.

---

### Task 4: 绩效 + 我的记录

**Files:**
- Modify: `packages/web/src/pages/PerformancePage.vue`
- Modify: `packages/web/src/pages/MyRecordsPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Tests: 保留 performance/records 相关测试；补充宽表列/空态断言。

**Interfaces:**
- 绩效筛选条：`AppDatePicker` + `AppSelect` + `AppButton`（下载 CSV）。
- 标注员/仲裁员/LLM 三张表用 `DataTable`；宽表横向滚动，姓名列固定。
- 判定明细保留现有筛选、下钻、CSV 行为。
- 我的记录用 `PageHeader` + `DataTable` + `EmptyState`。

- [ ] **Step 1: 迁移 Performance**，保持 queryString/CSV/三张表数据不变。
- [ ] **Step 2: 迁移 MyRecords**，保持领取/提交历史字段。
- [ ] **Step 3: 全量测试 + build + guard**。
- [ ] **Step 4: Commit** — `feat(web): restyle performance and my records`.

---

### Task 5: 成员 + Token + 项目管理

**Files:**
- Modify: `packages/web/src/pages/MembersPage.vue`
- Modify: `packages/web/src/pages/ApiTokensPage.vue`
- Modify: `packages/web/src/pages/ProjectManagementPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Tests: 保留 `apiTokens.test.ts`；补充一次性密钥/密码在暗色下可读的断言（class/token）。

**Interfaces:**
- 使用 `PageHeader`、`DataTable`、`AppDialog`、`AppForm`、`AppInput`、`AppButton`、`AppAlert`、`EmptyState`、`ErrorState`。
- 一次性 token/初始密码继续只在创建时显示；复制按钮、吊销、邀请、重置密码、禁用/删除确认行为不变。
- 项目管理的成员/项目配置表单不改 payload。

- [ ] **Step 1: 迁移 Members + ApiTokens**，确保一次性密钥/密码 chip 用 `--surface-raised`/`--text`。
- [ ] **Step 2: 迁移 ProjectManagement**，保持项目配置/成员管理行为。
- [ ] **Step 3: 全量测试 + build + guard**。
- [ ] **Step 4: Commit** — `feat(web): restyle members tokens and project management`.

---

### Task 6: 登录 + Setup + 准入考试

**Files:**
- Modify: `packages/web/src/pages/LoginPage.vue`
- Modify: `packages/web/src/pages/SetupPage.vue`
- Modify: `packages/web/src/pages/ExamPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Tests: 保留 `router.test.ts`、exam 相关测试；补登录/Setup 暗色表单断言。

**Interfaces:**
- 登录页：深色左右分栏或单卡，品牌区 + 表单；保留 redirect、needsSetup、错误码文案。
- Setup：首用户创建表单；保留提交与错误处理。
- 考试：介绍/答题/结果三态；保留计时、提交、进度、已提交路径。
- 全部使用 `AppForm`/`AppFormItem`/`AppInput`/`AppButton`/`AppAlert`。

- [ ] **Step 1: 迁移 Login**，保持 `homePath()`/`needsSetup`/错误提示。
- [ ] **Step 2: 迁移 Setup + Exam**，保持状态机与提交行为。
- [ ] **Step 3: 全量测试 + build + guard**。
- [ ] **Step 4: Commit** — `feat(web): restyle auth setup and exam`.

---

### Task 7: 内嵌面板与迁移收口

**Files:**
- Modify: `packages/web/src/components/QcPanel.vue`
- Modify: `packages/web/src/components/RoundReport.vue`
- Modify: `packages/web/src/components/RoutingReportCard.vue`
- Modify: `packages/web/src/components/InvalidationQueue.vue`
- Modify: `packages/web/src/components/RoundCompare.vue`
- Modify: `packages/web/src/components/JudgmentDrilldown.vue`
- Modify: `packages/web/src/components/QueryImportDialog.vue`（如仍有裸 EP）
- Modify: `packages/web/scripts/check-ui-imports.mjs`（缩小 staged allowlist）
- Delete: `packages/web/src/styles/tokens.css`（dead）
- Tests: 全量 + guard。

**Interfaces:**
- 六个内嵌面板全部改用 tokens/DataTable/SectionHeader/EmptyState；无 `#606266/#909399/#ebeef5/#fff` 硬编码。
- 迁移守卫的 staged 清单只保留真正复杂、计划后续处理的文件；更新脚本 allowlist。
- 删除死 token 文件与引用。

- [ ] **Step 1: 面板 token 化**，跑 QcPanel/RoundCompare 现有测试。
- [ ] **Step 2: 缩小 allowlist**，确保 `check:ui-imports` 只报预期 staged。
- [ ] **Step 3: 全量测试 + build + 手工暗色/窄屏走查**。
- [ ] **Step 4: Commit** — `refactor(web): finish P2 panel theming and migration guard`.

---

### Task 8: 收口验证

- [ ] `pnpm --filter web test` 全绿
- [ ] `pnpm --filter web build` 成功；记录体积
- [ ] `pnpm --filter web check:ui-imports` 的 staged 清单较 P1 明显缩小
- [ ] 1440/1512 宽表可读；<960 表单/卡片单列；暗色无白底白字
- [ ] Commit — `chore(web): verify AI-first UI P2`

---

### Task 9 (P3 之后): API Token 入口与说明

**Files:**
- Modify: `packages/web/src/utils/nav.ts` / `nav.test.ts`
- Modify: `packages/web/src/components/AppLayout.vue`（顶部钥匙图标保留为快捷入口）
- Modify: `packages/web/src/pages/ApiTokensPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`

**Interfaces:**
- AI 分组新增 `tokens` item，path `/settings/tokens`，label「API Token」。
- AI 分组对全部登录用户可见；`llm`（AI 评分员）仍只对 PM/admin 可见。
- 页面顶部新增三段说明：**它是什么**（CI/脚本/MCP/Agent 的 Bearer 凭据，不是浏览器登录方式）、**怎么用**（创建 → 只显示一次 → 存 CI secret → `Authorization: Bearer qj_...`，含 curl 与 MCP 配置示例）、**安全边界**（继承用户角色、建议专用最小权限账号、吊销即时生效、管理端点仅 session）。
- 不新增后端能力；沿用现有 token API 和复制/吊销行为。

- [ ] **Step 1: 更新 nav + 测试** — AI 分组含 tokens；raters 也能看到 API Token，但看不到 AI 评分员。
- [ ] **Step 2: 页面加说明区** — 三段式说明 + 可复制的 curl / MCP 示例；暗色 token 样式。
- [ ] **Step 3: 全量测试 + build + guard + 手工暗色走查**。
- [ ] **Step 4: Commit** — `feat(web): surface API tokens in AI navigation with usage guide`.

---

## Self-Review

- **Spec coverage:** 设计文档 10 的 P2 页面清单全部覆盖；P3 Landing 不在本计划。
- **Placeholder scan:** 无 TBD；未规定的文案沿用现有 i18n。
- **Type consistency:** `AppForm`/`AppFormItem` 名称与现有 `ui` 命名一致；分页 emit 与 Element Plus 对齐。
- **Review Focus tests:** 暗色可读性由 Task P2-5/P2-7 断言 + 手工走查；宽表由 P2-4/P2-7 走查；空/错/加载由各任务保留现有测试。
