# 阶段1：项目作用域信息架构 + Demo 双账号 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地设计的阶段1：全局"当前项目"上下文 + 路由/导航重构 + Demo 双账号（含演示标注员的预置标注历史），交付后 demo 体验正常、README"单项目假设"条目删除。

**Architecture:** 前端新增 `currentProject` Pinia store 作为项目上下文唯一来源，URL 保持 `/projects/:id/...` 可分享，全局路由守卫负责 URL↔store 和解（URL 优先 adopt，失效 id 重定向）；后端仅加排序与一个轮次简端点；demo 种子拆双账号并改记部分第一轮投票给演示标注员。

**Tech Stack:** Vue 3 + Element Plus + Pinia + vue-router + vitest（web）；Cloudflare Workers + Hono + drizzle/D1 + vitest（worker）。

**Spec:** `docs/superpowers/specs/2026-11-30-project-scoped-ia-design.md`（§A–§D + 决策 4）

## Global Constraints

- 测试命令：web = `pnpm -C packages/web test`，worker = `pnpm -C packages/worker test`；单文件用 `pnpm -C packages/web test -- <path>`。
- 所有新 UI 文案进 `packages/web/src/locales/zh-CN.ts`，禁止硬编码中文。
- 不改 API 的项目隔离语义、角色模型、评分/仲裁业务逻辑；demoGuard 的端点清单不变（仅扩展账号清单）。
- demo 种子行继续使用固定 `demo-` 前缀 id；wipe + reseed 保持幂等。
- 菜单隐藏只是 UX，API 仍 403 强制——新导航显隐逻辑不得在 API 侧开口子。
- 规格外排除项：`/projects/:id/settings`（评分配置编辑 UI）不在阶段1（六点需求均不需要，PATCH 保持 API-only）；阶段2（我的记录/全员明细/查询结果浏览）不在本计划。

## Review Focus

1. **失效项目 id**：demo 每日重置删掉访客项目后，其书签/localStorage 残留 → 守卫必须重定向到有效项目并 toast，不得渲染半残页面（Task 6 测试）。
2. **跨用户 localStorage 串号**：同一浏览器换账号登录 → 持久化 key 必须按 userId 隔离（Task 4 测试）。
3. **跨租户/不存在轮次的旧链接** `/rounds/:id` → `GET /api/rounds/:id` 返回 404，重定向回退到当前项目轮次列表（Task 1 + Task 5 测试）。
4. **判分中途切换项目** → `start(newId)` 必须重置 task/error/qualification，不得残留上一项目的题（Task 8 测试）。
5. **零项目租户**访问 `/projects` → 渲染空态页（PM/admin 见创建引导，rater 见联系管理员），不得死循环重定向（Task 6 测试）。

---

### Task 1: Worker — 项目列表排序 + `GET /api/rounds/:id`

**Files:**
- Modify: `packages/worker/src/routes/projects.ts`（GET `/` 处理器，44–51 行附近）
- Modify: `packages/worker/src/routes/rounds.ts`（在 `/rounds/:id/progress` 附近新增）
- Test: `packages/worker/test/projects.test.ts`、`packages/worker/test/rounds.test.ts`

**Interfaces:**
- Produces: `GET /api/rounds/:id` → `200 {id: string, projectId: string, name: string, status: string}`；非本租户/不存在 → `404 {error:"not_found"}`；未登录 → 401。任何已登录租户成员可读（不加 requireRole）。Task 5 的重定向依赖 `projectId` 字段名。

- [ ] **Step 1: 写失败测试**

`projects.test.ts` 新增：创建两个项目（间隔控制 createdAt），GET `/api/projects` 断言返回按 createdAt 升序、同刻按 id 升序。

`rounds.test.ts` 新增：
```ts
it("GET /api/rounds/:id returns round basics for any tenant member", async () => {
  // 以 rater 身份请求 → 200，body = { id, projectId, name, status }
});
it("GET /api/rounds/:id returns 404 for a round of another tenant", async () => { /* 404 {error:"not_found"} */ });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/worker test -- test/projects.test.ts test/rounds.test.ts`
Expected: 新增断言 FAIL（排序未定义 / 路由 404）

- [ ] **Step 3: 实现**

`projects.ts`：GET `/` 查询加 `.orderBy(asc(projects.createdAt), asc(projects.id))`（import `asc`）。

`rounds.ts`：新增 `app.get("/rounds/:id", ...)`——按 id 查 `evalRounds`，join/再查 `projects` 校验 `tenantId === c.get("tenantId")`，命中返回 `{id, projectId, name, status}`，否则 404。参照同文件 `findOwningRound` 的既有模式。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm -C packages/worker test -- test/projects.test.ts test/rounds.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/routes/projects.ts packages/worker/src/routes/rounds.ts packages/worker/test/projects.test.ts packages/worker/test/rounds.test.ts
git commit -m "feat(worker): order project list, add GET /api/rounds/:id"
```

---

### Task 2: Worker — demo 双账号 + demoGuard 扩展

**Files:**
- Modify: `packages/worker/src/demo/constants.ts`
- Modify: `packages/worker/src/demo/seed-base.ts`
- Modify: `packages/worker/src/middleware/demo-guard.ts`
- Test: `packages/worker/test/demo-seed-base.test.ts`、`packages/worker/test/demo-guard.test.ts`、`packages/worker/test/demo-reset.test.ts`

**Interfaces:**
- Produces（Task 3、10 依赖的常量名）:
  - `DEMO_RATER_USER_ID = "demo-user-rater"`、`DEMO_ADMIN_USER_ID = "demo-user-admin"`
  - `DEMO_RATER_EMAIL = "demo-rater@queryjudge.dev"`、`DEMO_ADMIN_EMAIL = "demo-admin@queryjudge.dev"`、`DEMO_PASSWORD = "demo2026"`（不变）
  - `DEMO_USER_ID`、`DEMO_EMAIL` 删除。
- demoGuard 语义：demo 实例上，session.userId ∈ {DEMO_RATER_USER_ID, DEMO_ADMIN_USER_ID} 时被拦；端点清单不变。

- [ ] **Step 1: 写失败测试**

`demo-seed-base.test.ts` 改写/新增：
```ts
it("seeds two loginable demo accounts with split roles", async () => {
  // demo-user-rater: users 行存在，memberships 仅 rater，raterQualifications qualified
  // demo-user-admin: memberships = project_manager + arbitrator，无 rater 资格行
  // 旧 "demo-user" 不存在
});
```
`demo-guard.test.ts`：两个新账号 id 在 demo 模式下被 guard 拦截（403），非 demo 账号不受影响。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/worker test -- test/demo-seed-base.test.ts test/demo-guard.test.ts test/demo-reset.test.ts`
Expected: FAIL（常量不存在 / 种子仍是旧账号）

- [ ] **Step 3: 实现**

`constants.ts`：按 Interfaces 替换常量（`DEMO_RATER_IDS` 等假用户常量保持不变）。

`seed-base.ts`：旧单一 demo 用户替换为两个用户（姓名"演示标注员"/"演示管理员"，均 hash 同一 DEMO_PASSWORD）；memberships：rater 账号一条 `rater`，admin 账号 `project_manager` + `arbitrator` 两条；raterQualifications 列表中 `DEMO_USER_ID` 替换为 `DEMO_RATER_USER_ID`（admin 不需要资格）；删除旧用户插入。

`demo-guard.ts`：`session?.userId` 与 `DEMO_USER_ID` 的比较改为对 `{DEMO_RATER_USER_ID, DEMO_ADMIN_USER_ID}` 集合的包含判断。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm -C packages/worker test -- test/demo-seed-base.test.ts test/demo-guard.test.ts test/demo-reset.test.ts`
Expected: PASS（demo-reset 若引用旧常量同步改）

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/demo/constants.ts packages/worker/src/demo/seed-base.ts packages/worker/src/middleware/demo-guard.ts packages/worker/test/
git commit -m "feat(worker): split demo account into rater and admin"
```

---

### Task 3: Worker — 种子改记：演示标注员的第一轮标注历史（决策 4）

**Files:**
- Modify: `packages/worker/src/demo/seed-rounds.ts`（双评种子循环，约 255–323 行；`seedRound1` 调用处）
- Test: `packages/worker/test/demo-seed-rounds.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `DEMO_RATER_USER_ID`。
- Produces: 第一轮中约 1/3 pair 的第一票（`…-a-{p}-1` assignment 与对应 judgment）归属 `demo-user-rater`；finalize 状态、pair 票数、label/arbitration 行不变。

- [ ] **Step 1: 写失败测试**

```ts
it("attributes a deterministic subset of round-1 first votes to the demo rater", async () => {
  // round-1 中存在 userId = DEMO_RATER_USER_ID 的 submitted assignments（kind="initial"）
  // 每条对应 judgment 的 judgeId 同为 DEMO_RATER_USER_ID，grade<2 的行 reason 非空
  // 同一 pair 不出现第三票；假 rater 的投票总数相应减少
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/worker test -- test/demo-seed-rounds.test.ts`
Expected: FAIL（无 demo rater 的投票）

- [ ] **Step 3: 实现**

双评种子函数增加可选参数 `reattributeFirstVoteTo?: string`：当 `p % 3 === 0` 时 `raterA` 取该值（grade/reason 仍由 `baseGrade`/`reasonFor` 生成，天然满足一致性）。仅 `seedRound1` 传入 `DEMO_RATER_USER_ID`，其余轮次不传。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm -C packages/worker test -- test/demo-seed-rounds.test.ts test/demo-seed-base.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/demo/seed-rounds.ts packages/worker/test/demo-seed-rounds.test.ts
git commit -m "feat(worker): seed demo rater's round-1 judging history"
```

---

### Task 4: Web — `currentProject` store

**Files:**
- Create: `packages/web/src/stores/currentProject.ts`
- Test: `packages/web/src/stores/currentProject.test.ts`

**Interfaces:**
- Consumes: `api` from `../api/client`；`useAuthStore`（取当前用户 id 作持久化 key 后缀）。
- Produces（Task 6/7/8/9 依赖）:
  - state: `projects: {id: string; name: string}[]`、`currentId: string | null`、`loaded: boolean`
  - `ensureLoaded(): Promise<void>`——幂等（loaded 后直接返回）；拉 `GET /api/projects`；持久化 id 在列表中 → 采用；不在 → 回退列表第一项；空列表 → `currentId = null`
  - `setCurrent(id: string): void`——更新 state + 写 `localStorage["qj:currentProject:<userId>"]`
  - `reset(): void`——清空 state（退出登录时调用；不清 localStorage）

- [ ] **Step 1: 写失败测试**

```ts
it("loads projects and falls back to the first when nothing is persisted", ...)
it("adopts the persisted id when it is still in the list", ...)
it("falls back to the first project when the persisted id is stale", ...)
it("sets currentId to null when the tenant has no projects", ...)
it("persists per user: switching accounts does not leak the previous user's project", ...)
it("setCurrent writes localStorage under qj:currentProject:<userId>", ...)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web test -- src/stores/currentProject.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `stores/currentProject.ts`**

参照 `stores/auth.ts` 的 pinia 写法；localStorage 读取容错（JSON/异常按无持久化处理）。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm -C packages/web test -- src/stores/currentProject.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/stores/currentProject.ts packages/web/src/stores/currentProject.test.ts
git commit -m "feat(web): add currentProject store"
```

---

### Task 5: Web — ProjectDetailPage 解体：查询集页 + 轮次页 + 轮次详情迁移

**Files:**
- Create: `packages/web/src/pages/QueriesPage.vue`（查询列表 tab 平移：分页、`QueryImportDialog`、导入预览）
- Create: `packages/web/src/pages/RoundsPage.vue`（轮次 tab 平移：列表 + `RoundCreateWizard`）
- Modify: `packages/web/src/pages/RoundDetailPage.vue:17`（`route.params.id` → `route.params.roundId`）
- Modify: `packages/web/src/components/RoundCreateWizard.vue:366,461`（push 改为 `/projects/${props.projectId}/rounds/${roundId}`）
- Modify: `packages/web/src/router.ts`
- Delete: `packages/web/src/pages/ProjectDetailPage.vue`
- Test: `packages/web/src/router.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `GET /api/rounds/:id`（响应含 `projectId`）。
- Produces（后续任务依赖的路由）:
  - `/projects/:id/queries` → QueriesPage；`/projects/:id/rounds` → RoundsPage；`/projects/:id/rounds/:roundId` → RoundDetailPage
  - `/projects/:id` → redirect `/projects/:id/rounds`
  - `/rounds/:roundId` → 解析重定向（组件 `RoundRedirectPage`：onMounted 调 `GET /api/rounds/:id`，成功 `router.replace(/projects/<projectId>/rounds/<roundId>)`，失败 replace `/projects`）

- [ ] **Step 1: 写失败测试（router.test.ts）**

```ts
it("redirects /projects/:id to its rounds tab", ...)
it("redirects /rounds/:roundId to the project-scoped round URL via the API", async () => {
  // mock api: GET /api/rounds/r1 → { id:"r1", projectId:"p1", ... }
  // 断言跳转 /projects/p1/rounds/r1
});
it("falls back to /projects when the round cannot be resolved", ...) // api reject → /projects
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web test -- src/router.test.ts`
Expected: FAIL（路由不存在）

- [ ] **Step 3: 实现**

两个新页面从 ProjectDetailPage 平移对应 tab 的 script/template（页头标题用 `t("page.queries.title")` / `t("page.rounds.title")`，新 locale key）；金标/考试/搜索源等入口按钮不随页面走（Task 9 进导航）。RoundDetailPage 参数改名。router.ts 按 Produces 加路由与 redirect 记录；`RoundRedirectPage` 用 `<script setup>` 极简组件。删除 ProjectDetailPage.vue。

- [ ] **Step 4: 跑测试确认通过 + 全量回归**

Run: `pnpm -C packages/web test`
Expected: PASS（含既有测试；ProjectDetailPage 相关引用已清）

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "refactor(web): split project detail into queries and rounds pages"
```

---

### Task 6: Web — 项目守卫 + 标注台/仲裁台路由迁移 + 旧路由重定向 + 无项目空态页

**Files:**
- Create: `packages/web/src/pages/ProjectEmptyPage.vue`（零项目空态）
- Modify: `packages/web/src/router.ts`
- Modify: `packages/web/src/pages/ExamPage.vue:208`、`packages/web/src/pages/RoundDetailPage.vue:289,293`（push 改项目作用域路径）
- Test: `packages/web/src/router.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `useCurrentProjectStore`（`ensureLoaded`/`setCurrent`/`currentId`/`projects`）。
- Produces:
  - 路由：`/projects/:id/tasks` → RatingPage、`/projects/:id/arbitration` → ArbitrationPage（页面暂仍用旧 store 逻辑，Task 8 接线）
  - `projectContextGuard(to)`：匹配 `/projects/:id/...` 时 `await ensureLoaded()`；`:id` 在列表中且 ≠ currentId → `setCurrent(:id)` 放行；不在列表 → `ElMessage` toast（locale key `layout.projectInvalid`）+ 重定向"当前有效项目的同名片段"（无有效项目 → `/projects`）
  - `/tasks`、`/arbitration` → 按 currentId 重定向（无 → `/projects`）；`/projects` → 有 currentId 时按角色分流（rater → tasks，其他 → rounds），无 → 渲染 ProjectEmptyPage

- [ ] **Step 1: 写失败测试（Review Focus 1、5）**

```ts
it("adopts the URL project id as current when it is valid", ...)
it("redirects a stale project id to the same page of the fallback project and toasts", ...)
it("redirects /tasks to the current project's tasks page", ...)
it("renders the empty page at /projects when the tenant has no projects", ...)
it("redirects /projects by role: rater → tasks, others → rounds", ...)
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web test -- src/router.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`router.ts`：导出 `projectContextGuard` 并 `router.beforeEach(projectContextGuard)` 注册在 `requireAuthGuard` 之后；`/projects` 用带 `beforeEnter` 的路由记录（无 currentId 时渲染 ProjectEmptyPage）。ProjectEmptyPage：el-empty + 按角色显示"去创建项目"（push `/settings/projects`，Task 7 建）或"请联系管理员开通项目"文案。ExamPage/RoundDetailPage 的 push 改用路由参数中的项目 id。

- [ ] **Step 4: 跑测试确认通过 + 全量回归**

Run: `pnpm -C packages/web test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): project context guard and desk route migration"
```

---

### Task 7: Web — 项目管理页（/settings/projects）取代项目列表页

**Files:**
- Create: `packages/web/src/pages/ProjectManagementPage.vue`
- Modify: `packages/web/src/router.ts`（`/settings/projects` 路由，meta.roles = PM/admin）
- Delete: `packages/web/src/pages/ProjectsPage.vue`
- Test: `packages/web/src/router.test.ts`（角色 meta 断言）

**Interfaces:**
- Consumes: Task 4 store（行点击 = `setCurrent` + push `/projects/:id/rounds`）；既有 `POST/PATCH/DELETE /api/projects(/:id)`。
- Produces: `/settings/projects` 页面：项目表格（名称/创建时间）+ 新建对话框 + 行内重命名 + 删除确认；列表数据变更后同步刷新 `currentProject.projects`。

- [ ] **Step 1: 写失败测试**

router.test.ts：`/settings/projects` 路由存在且 `meta.roles` 含 `tenant_admin`、`project_manager`，不含 `rater`（沿用 requireAuthGuard 的 403 测试模式）。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web test -- src/router.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

以 ProjectsPage 为底：列表/新建逻辑平移；新增重命名对话框（`PATCH {name}`）与删除确认（`DELETE`，204 后刷新；demo 实例 403 时提示被守卫拦截——沿用现有错误处理惯例）；行点击调用 `setCurrent` 并跳转。所有变更操作后调用 `currentProject.ensureLoaded()` 前先将 store `loaded` 置 false（或提供 `refresh()`）以保证列表同步。文案进 locale（`page.projectManage.*`）。删除 ProjectsPage.vue 与 `layout.navProjects` 以外的残留引用。

- [ ] **Step 4: 跑测试确认通过 + 全量回归**

Run: `pnpm -C packages/web test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): project management page under settings"
```

---

### Task 8: Web — rating/arbitration store 接收 projectId + 页面接线（Review Focus 4）

**Files:**
- Modify: `packages/web/src/stores/rating.ts:74-95`、`packages/web/src/stores/arbitration.ts`（对应 start）
- Modify: `packages/web/src/pages/RatingPage.vue`、`packages/web/src/pages/ArbitrationPage.vue`
- Test: `packages/web/src/stores/rating.test.ts`、`packages/web/src/stores/arbitration.test.ts`

**Interfaces:**
- Produces: `rating.start(projectId: string): Promise<void>`、`arbitration.start(projectId: string): Promise<void>`——设置 `projectId`、重置 `task/error/qualification`（切换项目不残留旧题），再 `loadNext()`；不再请求 `/api/projects`。`projects[0]` 逻辑与"单项目假设"注释删除。

- [ ] **Step 1: 改写失败测试**

```ts
it("start(projectId) claims the next task for the given project", async () => {
  // 断言不再调用 /api/projects；tasks/next 打到传入的 id
});
it("start with a new project id resets the previous task and error state", async () => {
  // 先有 task + error，start("p2") 后 task/error/qualification 被重置
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web test -- src/stores/rating.test.ts src/stores/arbitration.test.ts`
Expected: FAIL（签名未变）

- [ ] **Step 3: 实现**

store：`start(projectId)` 赋 `this.projectId = projectId`，清空 `task/error/qualification`，`loadNext()`。页面：`const projectId = computed(() => route.params.id as string)`；`onMounted(() => store.start(projectId.value))`；`watch(projectId, id => id && store.start(id))`。RatingPage 考试跳转改用 `projectId.value`。

- [ ] **Step 4: 跑测试确认通过 + 全量回归**

Run: `pnpm -C packages/web test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/stores/ packages/web/src/pages/RatingPage.vue packages/web/src/pages/ArbitrationPage.vue
git commit -m "refactor(web): desks operate on the route's project id"
```

---

### Task 9: Web — AppLayout 顶栏切换器 + 分组导航 + 文案

**Files:**
- Create: `packages/web/src/utils/nav.ts`、`packages/web/src/utils/nav.test.ts`
- Modify: `packages/web/src/components/AppLayout.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`（`layout.*` 新增/清理）

**Interfaces:**
- Consumes: Task 4 store；Task 5–7 的全部路由。
- Produces:
  - `buildNavSections(roles: string[], projectId: string | null): NavSection[]`；`NavSection = { key: "work"|"data"|"admin"|"settings"; items: { key: string; path: string; labelKey: string }[] }`。显隐矩阵：标注台=rater；仲裁台=arbitrator/PM/admin；准入考试=rater/PM/admin；查询集/轮次=全角色；绩效/金标/搜索源/LLM=PM/admin；项目管理=PM/admin；成员=tenant_admin。`projectId === null` 时 work/data/admin 三组为空（settings 组的项目管理仍可见）。
  - 顶栏切换器：`el-select` 绑定 `currentId`，change → `setCurrent` + 当前路由含 `:id` 时 `router.replace` 同名路由新 id，否则 push 默认页（rater→tasks，其他→rounds）。

- [ ] **Step 1: 写失败测试（utils/nav.test.ts）**

```ts
it("shows desks by role and hides project sections when no project", ...)
it("groups: rater sees 标注台/准入考试/查询集/轮次, no admin items", ...)
it("tenant_admin sees members; PM does not", ...)
it("paths are built with the given project id", ...) // /projects/p1/tasks 等
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web test -- src/utils/nav.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`utils/nav.ts` 纯函数。AppLayout：新增 header 通栏（品牌 + 切换器 + 用户区不动），sidebar 用 `el-menu-item-group` 按 section 渲染（`projectId` 为空时切换器位置显示"暂无项目"）；`onSelectProject` 按 Interfaces 导航。locale：`layout.navWork/navData/navAdmin/navSettings/navExam/navQueries/navRounds/navPerformance/navGolden/navSearchSources/navLlm/navProjectManage/noProject/projectInvalid` 等；删除 `navProjects`。

- [ ] **Step 4: 跑测试确认通过 + 全量回归 + 构建**

Run: `pnpm -C packages/web test && pnpm -C packages/web build`
Expected: PASS + 构建成功

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): header project switcher and grouped navigation"
```

---

### Task 10: Web — Landing 双 CTA + demo 常量 + 登录默认落地

**Files:**
- Modify: `packages/web/src/demo.ts`
- Create/Modify: `packages/web/src/demo.test.ts`（新）
- Modify: `packages/web/src/pages/LandingPage.vue`（demo 分支双按钮）
- Modify: `packages/web/src/pages/LoginPage.vue:39`（homePath 回退 `"/"` → `"/projects"`）
- Modify: `packages/web/src/locales/zh-CN.ts`（landing 文案）

**Interfaces:**
- Consumes: Task 2 的账号（邮箱字符串保持一致）。
- Produces: `demoCredentials(role: "rater" | "admin"): { email: string; password: string }`（demo.ts 导出；常量 `DEMO_RATER_EMAIL`/`DEMO_ADMIN_EMAIL`/`DEMO_PASSWORD`）。Landing 双按钮：「以标注员身份体验」→ login(rater) → push `/projects`；「以管理员身份体验」→ login(admin) → push `/projects`（角色分流由 Task 6 的 `/projects` 重定向完成）。

- [ ] **Step 1: 写失败测试**

```ts
it("returns the rater and admin demo credentials", () => {
  expect(demoCredentials("rater").email).toBe("demo-rater@queryjudge.dev");
  expect(demoCredentials("admin").email).toBe("demo-admin@queryjudge.dev");
  expect(demoCredentials("rater").password).toBe("demo2026");
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web test -- src/demo.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

demo.ts 按 Interfaces 改写；LandingPage demo 分支渲染两个按钮（`entering` 状态共用，错误提示不变），公开账号密码说明文案更新为两组；LoginPage 默认回退改 `/projects`。

- [ ] **Step 4: 跑测试确认通过 + 全量回归**

Run: `pnpm -C packages/web test`
Expected: PASS（landing-cta.test.ts 不受影响——resolver 仍返回 "demo"）

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): dual demo entry for rater and admin roles"
```

---

### Task 11: 文档与收尾（README / CHANGELOG / 全量验证）

**Files:**
- Modify: `README.md`（"在线演示"一节改写：双账号、各自能力、落地页双按钮；删除"单项目假设"条目，约 394 行）
- Modify: `CHANGELOG.md`（新增 Unreleased 条目）

- [ ] **Step 1: 全量测试 + 构建**

Run: `pnpm -C packages/worker test && pnpm -C packages/web test && pnpm -C packages/web build`
Expected: 全部 PASS

- [ ] **Step 2: 手动冒烟（demo 模式）**

`pnpm -C packages/worker dev`（[env.demo]）+ `pnpm -C packages/web dev`：标注员 CTA → 标注台可领题、顶栏显示当前项目；管理员 CTA → 轮次列表、可进仲裁台/绩效/项目管理；切换器切换无异常；旧 `/tasks` 书签跳转到新项目作用域 URL。

- [ ] **Step 3: 改写 README / CHANGELOG**

README"在线演示"：`demo-rater@queryjudge.dev` / `demo-admin@queryjudge.dev`（密码均 `demo2026`），标注员=领题判分，管理员=建轮次/配 LLM/搜索源/仲裁/绩效；删除"单项目假设"行。CHANGELOG：Added（双账号、项目切换器、新导航、GET /api/rounds/:id）、Changed（标注台/仲裁台按当前项目、旧路由重定向）、Removed（单项目假设）。

- [ ] **Step 4: Commit**

```bash
git add README.md CHANGELOG.md
git commit -m "docs: demo dual accounts and project-scoped IA"
```

---

## Self-Review 记录

- Spec 覆盖：§A→Task 4/6/8/9；§B→Task 5/6/7/9；§C→Task 2/10；§D→Task 1/8/11；决策 4→Task 3。`/projects/:id/settings` 经判断列入规格外排除（见 Global Constraints），待提出者确认。
- 类型一致：`DEMO_RATER_USER_ID`（Task 2 产出，Task 3 消费）；`GET /api/rounds/:id` 的 `projectId`（Task 1 产出，Task 5 消费）；`ensureLoaded/setCurrent/currentId`（Task 4 产出，Task 6/7/9 消费）；`start(projectId)`（Task 8 产出，页面消费）；`demoCredentials`（Task 10）。
- 中间态说明：Task 6 完成后标注台短暂仍按 projects[0] 工作（单项目 demo 下行为不变），Task 8 接线后消除；Task 5–8 之间部分页面入口暂不可达（直接 URL 可用），Task 9 导航补齐。
