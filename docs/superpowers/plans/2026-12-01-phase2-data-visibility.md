# 阶段2：数据可见性（我的记录 / 全员明细 / 查询结果浏览）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地规格 §E–§G：标注员可看自己领取与提交的标注记录（金标不标身份），管理员在绩效页按人/按轮次下钻全员判定明细，查询集支持"选查询 × 切轮次"浏览判定结果（PM/admin）。

**Architecture:** 两个新 worker 只读端点（本人 assignment 双源 union；管理员 judgments 多表 join 分页）+ 三个前端改动（我的记录页、绩效页明细区、JudgmentDrilldown 加可选轮次切换并接入查询集页）。全部沿用既有 join/分页/角色门惯例。

**Tech Stack:** 同阶段1（worker: Hono + drizzle/D1 + vitest；web: Vue 3 + Element Plus + Pinia + vitest）。

**Spec:** `docs/superpowers/specs/2026-11-30-project-scoped-ia-design.md`（§E–§G、决策 2）

## Global Constraints

- 测试命令：web = `pnpm -C packages/web test`，worker = `pnpm -C packages/worker test`。
- 新 UI 文案全部进 `packages/web/src/locales/zh-CN.ts`。
- 反污染红线：我的记录 API 不得暴露 golden 身份（golden 行的 source 折叠为 `"initial"`，不回显 `correct`）；查询结果浏览 API 维持 PM/admin 门（前端同步隐藏入口）。
- 沿用 snake_case 响应字段与 limit/offset 分页惯例（参照 queries.ts 列表端点）；D1 绑定变量上限 100，pair 集合过滤用 join 不用巨型 inArray。
- 菜单/入口隐藏只是 UX，API 仍 403 强制。

## Review Focus

1. **金标身份泄露**：我的记录响应中 golden 行必须与 initial 行不可区分（source 折叠、无 correct 字段）——标注员不得从 API 或 UI 推断探针身份（Task 1 测试）。
2. **越权看他人数据**：my/assignments 只返回本人行（换 user  cookie 不可见他人记录）；judgments 端点 rater 403（Task 1/3 测试）。
3. **union 分页正确性**：pair 行与 golden 行合并后按 assignedAt 倒序、分页不重不漏（Task 1 测试）。
4. **查询在某轮次无 pair**：结果浏览显示空态而非报错（既有端点已返回空 pairs，Task 5 前端呈现）。
5. **rater 访问查询结果区**：前端不渲染入口；直接调 API 被 403（Task 5 测试 + Task 3 既有行为）。

---

### Task 1: Worker — `GET /api/projects/:id/my/assignments`

**Files:**
- Modify: `packages/worker/src/routes/tasks.ts`（挂载新端点；复用 `latestSnapshot` 的 join 惯例）
- Test: `packages/worker/test/tasks.test.ts`

**Interfaces:**
- Produces: `GET /api/projects/:id/my/assignments?limit=&offset=&status=`（requireAuth + tenantScope；项目属本租户校验与既有端点一致）。响应：
  ```json
  { "assignments": [ { "assignment_id": "…", "status": "assigned|submitted|expired",
      "source": "initial|resample", "query_text": "…", "product_title": "…|null",
      "grade": 3, "reason": "…|null", "assigned_at": "ISO", "submitted_at": "ISO|null" } ],
    "total": 0 }
  ```
  - 覆盖 kind ∈ {initial, resample, golden}（**exam 排除**）；golden 行 source 一律输出 `"initial"`。
  - pair 行 grade/reason 取自 `judgments`（assignmentId 匹配）；golden 行 grade 取自 `golden_results`（assignmentId 匹配）、reason 恒 null；未提交行 grade/reason/submitted_at 为 null。
  - product_title：pair 行经 `pairs.snapshotId → productSnapshots.title`；golden 行经 `goldenTasks.productId` 的项目最新快照（`latestSnapshot` 同规则），无快照为 null。
  - 排序 assignedAt DESC（id tiebreak），union 之后分页（默认 limit 20，上限 100）；status 过滤在 union 两侧分别下推。

- [ ] **Step 1: 写失败测试（Review Focus 1、2、3）**

```ts
it("returns only the caller's assignments, newest first", async () => {
  // rater A 有 pair 提交 + golden 提交；rater B 的记录不出现在 A 的响应里
});
it("folds golden rows into source=initial with grade from golden_results and no correct field", async () => {
  // golden 行: source==="initial", grade===golden_results.grade, reason===null
  // 响应 JSON 任意层级不含 correct 字段
});
it("paginates across the pair+golden union without gaps or duplicates", async () => {
  // limit=2 翻页遍历，合并 id 集 = 全集，顺序 assignedAt 倒序
});
it("filters by status on both sources", async () => { /* status=submitted 时 assigned 行不出现 */ });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/worker exec vitest run test/tasks.test.ts`
Expected: FAIL（路由 404）

- [ ] **Step 3: 实现**

tasks.ts 新增 `app.get("/projects/:id/my/assignments", ...)`：校验项目属本租户（404）；两侧查询——pair 侧 `assignments ⋈ pairs ⋈ evalRounds(项目过滤) ⋈ queries ⋈ productSnapshots ⋈ judgments(assignmentId, source='human'/'resample' 最新一条)`，golden 侧 `assignments ⋈ goldenTasks ⋈ queries ⋈ goldenResults(assignmentId)` + 每行 `latestSnapshot` 取标题（N+1 可接受：单用户分页后 ≤100 行，且仅 golden 行需要）；合并、排序、切片、计数。

- [ ] **Step 4: 跑测试确认通过 + worker 全量**

Run: `pnpm -C packages/worker test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/routes/tasks.ts packages/worker/test/tasks.test.ts
git commit -m "feat(worker): my-assignments endpoint with golden folding"
```

---

### Task 2: Web — 我的记录页 + 导航项

**Files:**
- Create: `packages/web/src/pages/MyRecordsPage.vue`
- Modify: `packages/web/src/router.ts`（`/projects/:id/my` 路由）
- Modify: `packages/web/src/utils/nav.ts`（work 组加 myRecords，仅 rater）、`packages/web/src/utils/nav.test.ts`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/utils/nav.test.ts`、`packages/web/src/router.test.ts`

**Interfaces:**
- Consumes: Task 1 端点；Task 4（阶段1）store/路由惯例。
- Produces: 路由 `/projects/:id/my`；导航项 `{ key: "myRecords", path: "/projects/<id>/my", labelKey: "layout.navMyRecords" }` 位于 work 组仲裁台之后（仅 rater）；页面：状态筛选（全部/进行中/已提交/已过期）+ 表格（状态、查询、商品、分数、理由、来源、提交时间）+ 分页 + 空态（引导去标注台）。来源列仅 resample 显示"重评"tag，initial 不显示（golden 无从分辨）。

- [ ] **Step 1: 写失败测试**

nav.test.ts：`itemKeys(["rater"], "p1")` 含 `"myRecords"` 且位于 `"arbitration"` 之后（rater 无 arbitration，则位于 exam 前——断言相对顺序：`indexOf("rating") < indexOf("myRecords") < indexOf("exam")`）；PM/admin 不含 myRecords。router.test.ts：`/projects/p1/my` 有匹配路由记录。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web exec vitest run src/utils/nav.test.ts src/router.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

MyRecordsPage 以 QueriesPage 为模板（状态 select + el-table + el-pagination + 空态 el-empty 带"去标注台"按钮）；`watch(() => route.params.id)` 重载。router.ts 注册路由。nav.ts 加项。locale：`layout.navMyRecords`（我的记录）与 `page.myRecords.*`。

- [ ] **Step 4: 跑测试确认通过 + 全量回归**

Run: `pnpm -C packages/web test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): my records page for raters"
```

---

### Task 3: Worker — `GET /api/projects/:id/judgments`（管理员明细）

**Files:**
- Modify: `packages/worker/src/routes/performance.ts`（或新文件 judgments-admin 路由，挂载进 index.ts 既有 `/api` 组）
- Test: `packages/worker/test/performance.test.ts`

**Interfaces:**
- Produces: `GET /api/projects/:id/judgments?user_id=&round_id=&limit=&offset=`（requireRole PM/admin）。响应：
  ```json
  { "judgments": [ { "id": "…", "judge_name": "…", "source": "human|llm|arbitration|reused|resample",
      "grade": 3, "reason": "…|null", "round_id": "…", "round_name": "…",
      "query_text": "…", "product_title": "…|null", "created_at": "ISO" } ],
    "total": 0 }
  ```
  - judge_name：`judgments.judgeId → users.name`，null 时回退 `llmConfigs.name`（llmConfigId join），再 null。
  - 过滤：user_id（judgeId 精确）、round_id（pairs.roundId 精确）；均在下推 SQL。
  - 排序 createdAt DESC（id tiebreak）；count(*) 求 total。

- [ ] **Step 1: 写失败测试（Review Focus 2）**

```ts
it("returns 403 for raters", async () => { /* rater cookie → 403 */ });
it("lists judgments with judge names, newest first, paginated", async () => {
  // 断言 join 字段（round_name/query_text/product_title）、排序、total
});
it("filters by user_id and round_id", async () => { /* 各过滤一次，断言行集 */ });
it("resolves llm votes to the config name", async () => { /* llm 行 judge_name = 配置名 */ });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/worker exec vitest run test/performance.test.ts`
Expected: FAIL（路由 404）

- [ ] **Step 3: 实现**

单查询：`judgments ⋈ pairs ⋈ evalRounds ⋈ queries ⋈ productSnapshots ⋈ users(judgeId) ⋈ llmConfigs(llmConfigId)`，where 项目 + 可选过滤，order + limit/offset；total 用同 where 的 count。

- [ ] **Step 4: 跑测试确认通过 + worker 全量**

Run: `pnpm -C packages/worker test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/routes/ packages/worker/test/performance.test.ts
git commit -m "feat(worker): admin judgments drilldown endpoint"
```

---

### Task 4: Web — 绩效页"判定明细"区

**Files:**
- Modify: `packages/web/src/pages/PerformancePage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`（`page.performance.judgments.*`）

**Interfaces:**
- Consumes: Task 3 端点；页面既有 `report.raters`（人选项来源）与轮次列表（既有 rounds ref）。
- Produces: 绩效页底部新区块：按人 select（report.raters，可清空=全部）+ 按轮次 select（rounds，可清空=全部）+ 表格（时间/姓名/轮次/查询/商品/分数/来源/理由）+ 分页；筛选变更重置到第 1 页重新加载。与页面顶部日期/轮次筛选相互独立（本区自带轮次筛选）。

- [ ] **Step 1: 冒烟断言脚本（人工验证清单）**

本任务为纯模板接线（API 已被 Task 3 覆盖）：实现后在 Task 6 冒烟中验证——按人过滤行集变化、分页翻页、LLM 行姓名显示配置名。

- [ ] **Step 2: 实现**

PerformancePage 加 `judgments` 区：独立 `judgmentFilters = reactive({ userId: "", roundId: "", page: 1 })` + `loadJudgments()`（拼接 query string）+ watch 筛选重置页码。来源列用 tag 区分（human=人工、llm=LLM、arbitration=仲裁、reused=复用、resample=重评）。

- [ ] **Step 3: 全量回归 + 构建**

Run: `pnpm -C packages/web test && pnpm -C packages/web build`
Expected: PASS + 构建成功

- [ ] **Step 4: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): judgments drilldown section on performance page"
```

---

### Task 5: Web — 查询集结果浏览（JudgmentDrilldown 轮次切换 + 角色门）

**Files:**
- Modify: `packages/web/src/components/JudgmentDrilldown.vue`（可选 rounds prop + switchRound emit + watch roundId 重载）
- Modify: `packages/web/src/pages/QueriesPage.vue`（行点击打开结果浏览，PM/admin 限定）
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/pages/queryResults.test.ts`（新，挂载测试，参照 deskRetry.test.ts 模式）

**Interfaces:**
- Consumes: 既有 `GET /api/rounds/:id/queries/:queryId/judgments`（PM/admin）；`GET /api/projects/:id/rounds`（轮次选项）。
- Produces:
  - JudgmentDrilldown 新增可选 `rounds?: { id: string; name: string }[]`——提供时头部渲染轮次 el-select 并 `emit("switchRound", id)`；`watch(() => props.roundId, load)` 使切换后重载。不传 rounds 时行为与现状完全一致（RoundCompare 等旧调用零影响）。
  - QueriesPage：PM/admin 用户点击查询行 → 打开 JudgmentDrilldown（传项目轮次列表与最新轮次 id）；rater 点击无响应（行不可点、无入口）。

- [ ] **Step 1: 写失败测试（Review Focus 4、5）**

```ts
it("opens the drilldown with a round switcher for PM/admin on row click", async () => {
  // mock api: 查询列表 + 轮次列表 + drilldown payload
  // PM 挂载 QueriesPage，点击行 → 出现 dialog 与轮次选择器；切换轮次 → 重新请求对应 round 的 drilldown
});
it("does not open results for raters", async () => {
  // rater 挂载，点击行 → 无 dialog、无 drilldown 请求
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm -C packages/web exec vitest run src/pages/queryResults.test.ts`
Expected: FAIL（无行点击行为/无切换器）

- [ ] **Step 3: 实现**

JudgmentDrilldown：加 props/emit/watch（头部 select 仅在 rounds 非空时渲染）。QueriesPage：`canManage` computed（同 PerformancePage 惯例）+ 行 click（仅 canManage）+ `drill = reactive({ queryId, roundId })` + 轮次列表加载（canManage 时才请求）+ switchRound 处理。空 pairs 时 drilldown 表格自带空态（既有）。

- [ ] **Step 4: 跑测试确认通过 + 全量回归 + 构建**

Run: `pnpm -C packages/web test && pnpm -C packages/web build`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): per-round query results browsing on queries page"
```

---

### Task 6: 文档 + 全量验证 + 本地冒烟

**Files:**
- Modify: `README.md`（在线演示：两账号能力补充 我的记录/判定明细/结果浏览；特性矩阵如提及导航结构则同步）
- Modify: `CHANGELOG.md`（Unreleased 追加阶段2条目）

- [ ] **Step 1: 全量测试 + 构建**

Run: `pnpm -C packages/worker test && pnpm -C packages/web test && pnpm -C packages/web build`
Expected: 全部 PASS

- [ ] **Step 2: 本地 demo 冒烟（wrangler dev --env demo + 本地 D1 迁移/种子）**

标注员：我的记录显示预置历史（含改记的金标行但无身份标识）、状态筛选、分页；管理员：绩效页判定明细（按人/按轮次过滤、LLM 行显示配置名）、查询集选查询切轮次看结果；rater 直接访问 drilldown API 403。

- [ ] **Step 3: 文档更新并提交**

```bash
git add README.md CHANGELOG.md
git commit -m "docs: phase-2 data visibility"
```

---

## Self-Review 记录

- Spec 覆盖：§E→Task 1/2；§F→Task 3/4；§G→Task 5；决策 2（双侧可见性）→Task 1–5。
- 类型一致：`my/assignments` 行字段（Task 1 产出，Task 2 消费）；`judgments` 行字段（Task 3 产出，Task 4 消费）；JudgmentDrilldown `rounds`/`switchRound`（Task 5 内部自洽，旧调用方零改动）。
- 裁决（随计划记录，供提出者否决）：
  1. golden 行的 reason 恒为 null（golden_results 无 reason 列，规格"grade/reason 取自 golden_results"以实际 schema 为准）；
  2. 我的记录 API 的 source 折叠为 initial/resample 两值（规格"不标注 golden 身份"的最严实现，devtools 亦不可辨）；
  3. 我的记录页省略"行展开"（所有字段已平铺为列，YAGNI）；
  4. 绩效明细区使用自带筛选，与页面顶部日期筛选独立（规格"顶部按人/按轮次过滤"）。
