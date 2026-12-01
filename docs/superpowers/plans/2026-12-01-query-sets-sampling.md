# Query Set 与抽样（v1）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为评测平台新增 query set 资产（冻结、可复用、可审计）与三种抽样建集方式（随机/分层/PPS），并让搜索源轮次可引用集合而非全库。

**Architecture:** 纯函数抽样核心（`sampling.ts`，seeded RNG，预览与创建共用同一实现）+ 新 Hono 路由 `query-sets.ts`（preview/create/list/detail/patch/delete）+ `eval_rounds` 可空列引用集合。web 端向导逻辑抽成纯模块（`querySetWizard.ts`）配 vitest，SFC 保持薄壳。

**Tech Stack:** Cloudflare Workers + Hono + drizzle-orm + D1（worker）；Vue 3 + vitest（web）；无新外部依赖。

**Spec:** `/Users/blacexo/.opencode/plan/2026-12-01-query-sets-sampling-design.md`（二期 badcase 圈选与定向抽样**不在**本计划内——设计文档 §9.2 刻意推迟其公式细化，v1 落地后单独出计划）

## Global Constraints

- D1 单语句绑定变量上限 100：批量插入分块，沿用 `queries.ts` 的 12 行/句模式（members 插入 5 列 × 12 行 = 60 绑定，安全）；
- 所有新端点：`requireAuth` + `tenantScope` + `requireRole("tenant_admin", "project_manager")`（rater/arbitrator → 403，双盲卫生）；
- 跨项目/跨租户 id 一律 404 `not_found`，与不存在不可区分；
- 集合创建后成员不可变；name/description 可 PATCH；
- spec 中的 `library_size`、`drawn_at` 由服务端在真抽时盖章，不信任客户端；
- seed 为必填整数（向导负责生成默认值并展示），相同 spec+seed+库状态 ⇒ 相同成员；
- 测试基架：`@cloudflare/vitest-pool-workers`，`beforeAll` 里 `applyD1Migrations(env.DB, env.TEST_MIGRATIONS)`，请求经 `SELF.fetch`（参照 `test/rounds.test.ts` 头部）；
- demo 判定用 `isDemoMode(env)`（`src/demo/gate.ts`）；测试中 demo 环境构造：`{ ...env, DEMO_MODE: "true" } as Env`（参照 `test/demo-guard.test.ts:25`）；
- i18n 仅 `zh-CN.ts` 一个 locale 文件，新增 key 加在那里。

## Review Focus

1. **null 频次 query 进 stratified**：只能落入 `unknown` 层、不进入分位切点计算、不扭曲头腰尾边界（Task 3 测试钉死）；
2. **preview 与 create 一致性**：同 spec+seed+库，preview 返回的各层人口/数量与 create 实际落库成员完全一致（Task 5 测试钉死）；
3. **老调用回归**：不传 `query_set_id` 的轮次创建行为逐字节不变（全库 fetch_jobs、响应 `query_set: null`）（Task 7 测试钉死）；
4. **demo 护栏不对称性**：demo 部署引用 2001 成员集合 → 409；非 demo 同请求 → 201（Task 7 测试钉死）；
5. **评分员不可见集合**：rater 对 query-sets 全部端点 403，轮次列表评分员视图无 `query_set` 键（Task 5/6/7 测试钉死）。

---

### Task 1: 数据表与迁移

**Files:**
- Create: `packages/worker/src/db/schema-query-sets.ts`
- Modify: `packages/worker/src/db/schema.ts`（末尾加 `export * from "./schema-query-sets";`）
- Modify: `packages/worker/src/db/schema-judging.ts`（`evalRounds` 加列）
- Create: `packages/worker/drizzle/0014_<generated>.sql`（drizzle-kit 生成）
- Test: `packages/worker/test/schema-query-sets.test.ts`

**Interfaces:**
- Produces（后续全部任务依赖）:
```ts
export const querySets: SQLiteTable;        // 列见下
export const querySetMembers: SQLiteTable;
export type QuerySet = typeof querySets.$inferSelect;
export type QuerySetMember = typeof querySetMembers.$inferSelect;
```
`query_sets` 列：`id text pk`；`projectId text notNull ref projects.id`；`name text notNull`；`description text`；`method text notNull`（TS enum：`["random","stratified","pps","badcase_collect","targeted"]`，注释注明后两个为二期预留，创建路由 v1 只放行前三个）；`spec text notNull`（JSON）；`parentSetId text`（可空自引用，二期 fork 用，v1 恒 null）；`createdBy text notNull`；`createdAt`（复用文件内 `createdAt()` 模式）。索引 `(project_id, created_at)`。
`query_set_members` 列：`querySetId text notNull ref querySets.id`；`queryId text notNull ref queries.id`；`stratum text`；`inclusionProb real notNull`；`source text notNull default "sampled"`（TS enum 含二期值 `"badcase_low_ndcg","arbitration_overturn","resample_overturn","manual"`）；`sourceRoundId text`；`note text`。复合主键 `(query_set_id, query_id)`；索引 `(query_set_id)`、`(query_id)`。
`evalRounds` 增列：`querySetId: text("query_set_id").references(() => querySets.id)`（可空，镜像 `searchSourceId` 模式）。注意 `schema-judging.ts` → `schema-query-sets.ts` 的引用沿用懒加载 `.references(() => …)` 惯例（`schema.ts:224-227` 注释说明的模式），`schema-query-sets.ts` 只 import `./schema`（projects），不得反向 import `schema-judging`。

- [ ] **Step 1: 写失败测试** `test/schema-query-sets.test.ts`
断言：迁移应用后 (a) 插入 set + 2 个 members 可回读且字段一致；(b) 同 `(query_set_id, query_id)` 二次插入抛 UNIQUE 冲突；(c) `eval_rounds` 插入 `query_set_id` 为 null 与为合法 set id 均成功。fixtures 参照 `test/rounds.test.ts` 的 tenant/project 建法。
- [ ] **Step 2: 运行确认失败** `pnpm --filter worker test -- schema-query-sets` → 表不存在报错
- [ ] **Step 3: 实现 schema 文件 + 修改两处**，然后生成迁移：`cd packages/worker && pnpm exec drizzle-kit generate`，检查生成的 SQL 含两表 + `eval_rounds` 的 `ALTER TABLE … ADD COLUMN query_set_id`
- [ ] **Step 4: 重跑测试确认通过**
- [ ] **Step 5: Commit** `feat(worker): add query_sets and query_set_members tables`

### Task 2: 抽样核心 —— seeded RNG、过滤器与 random 方法

**Files:**
- Create: `packages/worker/src/judging/sampling.ts`
- Test: `packages/worker/test/sampling.test.ts`

**Interfaces:**
- Produces（Task 3/4 扩展、Task 5 消费）:
```ts
export interface LibraryQuery { id: string; frequency: number | null; category: string | null; queryType: string | null }
export interface SampleFilters { category?: string; queryType?: string }
export type SamplingSpec =
  | { method: "random"; size: number; seed: number; filters?: SampleFilters }
  | { method: "stratified"; seed: number; filters?: SampleFilters; strata: StrataSpec }
  | { method: "pps"; size: number; seed: number; filters?: SampleFilters };
// StrataSpec 的类型声明随本任务一并落地（语义在 Task 3 实现）：
export type StrataSpec =
  | { mode: "auto_quantile"; tiers?: { head: number; mid: number; tail: number }; quota: Record<string, number> }
  | { mode: "manual"; boundaries: { key: string; minFreq: number }[]; quota: Record<string, number> };
export interface DrawnMember { queryId: string; stratum: string | null; inclusionProb: number }
export interface DrawStats { frameSize: number; excludedNullFrequency: number; strata: { key: string; population: number; quota: number }[] }
export interface DrawResult { members: DrawnMember[]; stats: DrawStats }
export class SamplingError extends Error { constructor(readonly code: "empty_frame" | "quota_exceeds_population" | "invalid_spec") }
export function mulberry32(seed: number): () => number
export function drawSample(spec: SamplingSpec, library: LibraryQuery[]): DrawResult
```
语义：filters 先做精确匹配过滤得到 frame；frame 为空且请求量 >0 → `SamplingError("empty_frame")`。random：frame 上做 seeded 部分 Fisher–Yates 取前 `size` 个（`size ≥ frame.length` 时全取）；成员 `stratum: null`，`inclusionProb = 实际抽取数 / frame.length`。stats：`frameSize = frame.length`，`excludedNullFrequency = 0`，`strata = []`。本任务 stratified/pps 分支抛 `SamplingError("invalid_spec")` 占位，Task 3/4 替换。

- [ ] **Step 1: 写失败测试**：(a) `mulberry32(42)` 两次调用序列相同；(b) 1000 条库抽 100：成员 100 条、无重复、`inclusionProb === 0.1`、同 seed 两次结果逐元素相同、不同 seed 结果不同；(c) filters 生效（category 不匹配的不出现）；(d) 空 frame 抛 `empty_frame`
- [ ] **Step 2: 运行确认失败** `pnpm --filter worker test -- sampling`
- [ ] **Step 3: 实现 `sampling.ts`**（mulberry32 约 10 行；部分 Fisher–Yates 从头部交换 `size` 次）
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: Commit** `feat(worker): add seeded sampling core with random draw`

### Task 3: 抽样核心 —— stratified（自动分位 / 手动阈值 / unknown 层）

**Files:**
- Modify: `packages/worker/src/judging/sampling.ts`
- Test: `packages/worker/test/sampling.test.ts`

**Interfaces:**
- Produces:
```ts
export const UNKNOWN_STRATUM = "unknown";
```
（`StrataSpec` 类型已在 Task 2 声明，本任务实现其语义。）
规则（实现必须严格遵守）：
- `frequency === null` 的 query **不参与分位计算、不进入任何频次层**，全部归入 `UNKNOWN_STRATUM` 层；`quota["unknown"]` 缺省为 0；
- auto_quantile：非 null query 按 `(frequency desc, id asc)` 排序，按 tiers（默认 `{head:0.1, mid:0.3, tail:0.6}`）比例用 `Math.round` 切秩分配层（**按秩不按值**，避免同频值跨切点歧义）；存档 boundaries 的 `minFreq` 取各层实际最小频次；层 key 固定 `head/mid/tail`；
- manual：boundaries 按 `minFreq` 降序，query 落入首个 `minFreq <= frequency` 的层；低于最小边界的归入最后一层；校验：boundaries 非空、key 唯一、`minFreq >= 0`、quota 键 ⊆ 层键 ∪ `{unknown}`，违反 → `SamplingError("invalid_spec")`；
- 每层内部用同一 seeded RNG 做部分 Fisher–Yates（层顺序：boundaries 顺序，unknown 最后），保证整体确定性；
- 任一层 `quota > population` → `SamplingError("quota_exceeds_population")`；
- 成员 `inclusionProb = quota_s / population_s`，`stratum = 层 key`；stats.strata 含 unknown 层（population 为 null 频次计数）。

- [ ] **Step 1: 写失败测试**：(a) 构造 100 条非 null + 30 条 null：auto 模式下 boundaries 与纯非 null 库计算结果一致（null 不扭曲切点），30 条 null 全部且仅出现在 unknown 层；(b) 各层成员数 == quota、`inclusionProb == quota/population`；(c) 同 seed 两次逐元素相同；(d) `quota.head` 超人口抛 `quota_exceeds_population`；(e) manual 模式：手动切点生效、低于最小边界者入最后一层、quota 键非法抛 `invalid_spec`；(f) `quota.unknown` 缺省时无 null query 入样
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现 stratified 分支**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: Commit** `feat(worker): add stratified sampling with unknown-frequency stratum`

### Task 4: 抽样核心 —— PPS

**Files:**
- Modify: `packages/worker/src/judging/sampling.ts`
- Test: `packages/worker/test/sampling.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `drawSample`/`DrawResult`/`SamplingError`
- 算法（Efraimidis–Spirakis 加权无放回）：frame 中 `frequency > 0` 的 query 各算 key `k = rand()^(1/frequency)`，取 key 最大的 `size` 个（key 并列按 query id 字典序，保证确定性）；`frequency` 为 null 或 0 的不参与且计入 `stats.excludedNullFrequency`；`inclusionProb = min(1, size × frequency / Σf)`（Σf 为全部合格 query 频次和）；`size ≥ 合格数` 时全部入选且 `inclusionProb = 1`。

- [ ] **Step 1: 写失败测试**：(a) null/0 频次被排除且 `excludedNullFrequency` 计数正确；(b) 高频 query 的入选率显著高于低频（固定 seed 下构造 1:1000 频次各 50 条抽 50，断言高频组入选数 > 低频组）；(c) `inclusionProb` 符合公式且封顶 1；(d) 同 seed 确定性；(e) `size ≥ 合格数` → 全取且 prob 1
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现 pps 分支**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: Commit** `feat(worker): add PPS sampling`

### Task 5: query-sets 路由 —— preview 与 create

**Files:**
- Create: `packages/worker/src/routes/query-sets.ts`
- Modify: `packages/worker/src/index.ts`（在 `queriesRoutes` 注册行后加 `app.route("/api/projects/:id/query-sets", querySetsRoutes);`）
- Test: `packages/worker/test/query-sets.test.ts`

**Interfaces:**
- Consumes: Task 1 表、Task 2-4 `drawSample`/`SamplingError`/`SamplingSpec`、`auditLog(db, {…})`（`src/audit/log.ts`）、`requireRole`、`tenantScope`
- Produces（Task 6/7 与 web 端依赖的形状）:
  - `POST /api/projects/:id/query-sets/preview`：body `{ spec }`（zod：`quota` 可缺省、缺省按 `{}`）；200 `{ stats: DrawStats & { strata }, estimated_size: number }`（estimated_size = 实际会抽的总数）；不落库；
  - `POST /api/projects/:id/query-sets`：body `{ name: string(1..200), description?: string, spec }`；201 `{ set: { id, name, description, method, spec, member_count, created_at } }`；400 `quota_exceeds_population | empty_frame | invalid_spec | set_too_large`（成员总数 > 50000）；404 跨项目；
  - 落库 spec = `{ ...请求spec, library_size: <服务端实测frame对应库总行数>, drawn_at: <ISO> }`；members 的 `source` 显式写 `"sampled"`；审计 `action: "query_set.create", entity: "query_set", entityId: set.id, detail: { name, method, member_count }`。
- 错误映射：`SamplingError.code` 原样作为 400 的 `error` 字段。zod 层：`seed` 必填 int ≥0；random/pps `size` int 1..50000；method 只放行 v1 三种。

- [ ] **Step 1: 写失败测试**：(a) rater 调两个端点均 403（用 `makeQualifiedRater`）；(b) preview 返回各层人口且 `query_sets` 表仍为空；(c) **preview/create 一致性**：同一 stratified spec+seed，preview 的 strata 人口/配额与 create 落库成员的分层计数逐一相等，且同 seed 重复 create 两个集合成员完全相同；(d) create 落库 spec 含服务端 `library_size/drawn_at`；(e) quota 超人口 → 400 `quota_exceeds_population`；(f) 审计行存在；(g) 跨项目 id → 404；(h) null 频次 query 只出现在 `unknown` 层成员中（抽查 stratum 字段）
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现 `query-sets.ts`**（`findOwningProject` 局部助手按 `queries.ts:47-58` 同款；库查询只 select `id, frequency, category, queryType` 四列；members 分块插入）
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: Commit** `feat(worker): add query-set preview and create endpoints`

### Task 6: query-sets 路由 —— list / detail / patch / delete

**Files:**
- Modify: `packages/worker/src/routes/query-sets.ts`
- Test: `packages/worker/test/query-sets.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/projects/:id/query-sets` → `{ sets: [{ id, name, description, method, member_count, referenced_rounds, created_at }] }`，按 `created_at desc, id desc`；`referenced_rounds` = `eval_rounds.query_set_id` 计数；
  - `GET /api/projects/:id/query-sets/:sid` → `{ set: {…含 spec}, members: [{ query_id, text, stratum, inclusion_prob, source }], total }`，`?limit`（默认 50，上限 500）`?offset`，members 按 `query_id asc`，join queries 取 text；
  - `PATCH /api/projects/:id/query-sets/:sid`：zod strict `{ name?: string(1..200), description?: string | null }`，其余键拒绝；200 返回更新后 set；
  - `DELETE /api/projects/:id/query-sets/:sid`：被任一轮次引用 → 409 `set_in_use`；否则先删 members 再删 set，204；审计 `query_set.delete`。
  - 全部端点：rater 403、跨项目/不存在 404。

- [ ] **Step 1: 写失败测试**：(a) list 的 `member_count`/`referenced_rounds` 计数正确（建一个引用轮次验证后者）；(b) detail 分页 `limit/offset/total` 正确、members 含 query text；(c) PATCH 改 name 生效、携带 `method` 键被 zod 拒绝（400）；(d) DELETE 被引用集合 → 409 `set_in_use`，未引用 → 204 且 members 级联清除；(e) rater 全端点 403；(f) 跨项目 404
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现四个端点**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: Commit** `feat(worker): add query-set list/detail/patch/delete endpoints`

### Task 7: 轮次创建集成（query_set_id 引用 + 双护栏）

**Files:**
- Modify: `packages/worker/src/routes/rounds.ts`（`createSchema`、搜索源分支、`serializeRound` 及全部调用点）
- Modify: `packages/worker/src/demo/gate.ts`（加 `export const DEMO_ROUND_QUERY_CAP = 2000;`）
- Test: `packages/worker/test/rounds.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `evalRounds.querySetId`、`querySetMembers`；`isDemoMode`（`src/demo/gate.ts`）
- Produces:
  - `createSchema` 增 `query_set_id: z.string().min(1).optional()`；
  - 搜索源分支：传了 `query_set_id` → 集合须属本项目（否则 404 `not_found`）；成员为空 → 409 `empty_set`；`isDemoMode(c.env)` 且成员数 > `DEMO_ROUND_QUERY_CAP` → 409 `demo_round_too_large`；fetch_jobs 只为成员创建（query id 升序），轮次行写 `querySetId`。未传 → 现有全库逻辑原样；
  - 文件导入分支：忽略 `query_set_id`（不存、不校验），加注释说明；
  - `serializeRound(row, pairCounts, includeJudging, querySet?: { id: string; name: string } | null)`：仅当 `includeJudging && querySet !== undefined` 时输出 `query_set` 键（值为传入对象或 null）；所有既有调用点同步：管理视图的 create 响应、GET 列表、GET 详情用一次 `inArray` 批量查 set 名称传入；评分员视图（includeJudging=false）永不输出。

- [ ] **Step 1: 写失败测试**（新 describe 块）：(a) 建 5 成员集合 → 引用创建轮次：fetch_jobs 恰好 5 行且 query_id 集合相等、轮次行 `query_set_id` 已存、响应 `query_set = { id, name }`；(b) 不存在的 set id → 404；他项目 set → 404；(c) 空集合（建集后删光成员不行——改用 quota 全 0 建出的 0 成员集合）→ 409 `empty_set`；(d) demo 环境（`{ ...env, DEMO_MODE: "true" }`）+ 2001 成员集合 → 409 `demo_round_too_large`；同请求普通环境 → 201；(e) 回归：不传 `query_set_id` → fetch_jobs 覆盖全库、响应 `query_set: null`；(f) rater 身份 GET 轮次列表 → 无 `query_set` 键
- [ ] **Step 2: 运行确认失败**
- [ ] **Step 3: 实现 rounds.ts 与 gate.ts 改动**
- [ ] **Step 4: 运行确认通过（含既有 rounds 测试全绿）**
- [ ] **Step 5: Commit** `feat(worker): let search-source rounds draw from a query set`

### Task 8: web 向导纯逻辑模块

**Files:**
- Create: `packages/web/src/utils/querySetWizard.ts`
- Test: `packages/web/src/utils/querySetWizard.test.ts`

**Interfaces:**
- Produces（Task 9/10 消费）:
```ts
export const SOFT_WARN_QUERY_COUNT = 2000;
export interface WizardState {
  method: "random" | "stratified" | "pps";
  category?: string; queryType?: string;
  size?: number;                          // random/pps
  strataMode?: "auto_quantile" | "manual";
  manualBoundaries?: { key: string; minFreq: number }[];
  quota?: Record<string, number>;         // stratified
  seed: number;
}
export function buildSpec(s: WizardState):
  | { ok: true; spec: Record<string, unknown> }
  | { ok: false; errors: string[] };      // 中文错误文案，供表单直接展示
export function estimatedPairs(memberCount: number, topN: number): number;
export function needsSizeWarning(memberCount: number): boolean;  // > SOFT_WARN_QUERY_COUNT
```
`buildSpec` 校验：random/pps 的 size 为 1..50000 整数；stratified 至少一层 quota > 0；manual 模式 boundaries 非空、key 唯一、minFreq ≥0；seed 为非负整数。产出的 spec 形状与 worker zod schema 对齐（snake_case：`query_type`、`min_freq`、`auto_quantile`）。

- [ ] **Step 1: 写失败测试**：合法三方法各一例产出预期 spec；非法输入逐条产出对应中文错误；`estimatedPairs(3000, 20) === 60000`；`needsSizeWarning(2000) === false`、`needsSizeWarning(2001) === true`
- [ ] **Step 2: 运行确认失败** `pnpm --filter web test -- querySetWizard`
- [ ] **Step 3: 实现模块**
- [ ] **Step 4: 运行确认通过**
- [ ] **Step 5: Commit** `feat(web): add query-set wizard logic module`

### Task 9: web 页面 —— 建集向导、集合列表/详情、路由

**Files:**
- Modify: `packages/web/src/pages/QueriesPage.vue`（加「抽样建集」入口与向导弹窗）
- Create: `packages/web/src/pages/QuerySetsPage.vue`
- Modify: `packages/web/src/router.ts`（`projects/:id/query-sets` → QuerySetsPage，置于 queries 路由后）
- Modify: `packages/web/src/locales/zh-CN.ts`（新增文案 key）
- Test: `packages/web/src/router.test.ts`（加新路由断言）

**Interfaces:**
- Consumes: `api<T>()`（`src/api/client.ts`）、Task 5/6 端点形状、Task 8 `buildSpec`
- 行为钉死（视觉细节留给 builder）：向导五步 = 过滤条件 → 方法选择（分层再选自动/手动）→ 层配额（进入该步时先调 preview 展示各层人口，含 null 频次数量提示）→ seed（默认 `Math.floor(Math.random() * 2**31)`，可改）→ 预览确认 → 命名提交；preview 的 400 错误码映射为表单错误文案；列表页列：名称/方法/成员数/被引用轮次数/创建时间；详情页：spec 摘要 + 成员分页表（query 文本/层/入样概率）；删除被引用集合时把 409 `set_in_use` 显示为「集合正被 N 个轮次引用，不可删除」。

- [ ] **Step 1: 写失败测试**：`router.test.ts` 断言 `/projects/p1/query-sets` 匹配到 QuerySetsPage
- [ ] **Step 2: 运行确认失败** `pnpm --filter web test -- router`
- [ ] **Step 3: 实现页面、路由与文案**
- [ ] **Step 4: 运行确认通过 + `pnpm --filter web build` 无类型错误**
- [ ] **Step 5: Commit** `feat(web): add query-set wizard, list and detail pages`

### Task 10: web 轮次创建 —— 集合选择器与软警告

**Files:**
- Modify: `packages/web/src/pages/RoundsPage.vue`（轮次创建表单）
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: 复用 Task 8 的 `needsSizeWarning/estimatedPairs`（已测）；无新测试文件

**Interfaces:**
- Consumes: Task 8 两函数、Task 6 list 端点
- 行为钉死：创建表单在选了搜索源后出现「query 集」下拉，选项 = `全库（默认）` + 集合列表（label 含成员数）；选中集合且 `needsSizeWarning(member_count)` 为真时显示警告文案「预计生成约 {estimatedPairs(member_count, top_n)} 个 pair，超出单轮目标负载」，不拦截提交；提交体在选中时带 `query_set_id`；demo 部署下 409 `demo_round_too_large` 映射为「演示环境单轮规模最大 {cap} query」错误提示。

- [ ] **Step 1: 实现表单改动与文案**
- [ ] **Step 2: 验证 `pnpm --filter web test` 与 `pnpm --filter web build` 全绿**
- [ ] **Step 3: Commit** `feat(web): add query-set selector with size warning to round creation`

### Task 11: 收尾 —— CHANGELOG 与全量验证

**Files:**
- Modify: `CHANGELOG.md`（Unreleased 段，沿用现有条目格式）

- [ ] **Step 1: 更新 CHANGELOG**：worker（query set 实体、三种抽样、轮次引用、demo 护栏）与 web（向导、列表、选择器）各一条
- [ ] **Step 2: 全量验证**：`pnpm --filter worker test`、`pnpm --filter web test`、`pnpm --filter worker exec tsc --noEmit`、`pnpm --filter web build` 全部通过
- [ ] **Step 3: Commit** `docs: changelog for query sets and sampling`
