# M4 质控 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 三层质控上线：黄金题（题库管理 + 准入考试 + 任务内混入 + 熔断）、过程一致率（双人一致率 + Cohen's Kappa）、事后抽样重评（翻案回流仲裁）；同时收紧 M2 遗留的取题权限（须通过考试的标注员才可领取任务）。

**Architecture:** 迁移 0005 新增 4 张表（golden_tasks / golden_results / rater_qualifications / resample_records）并重建 assignments 表（pair_id 改可空 + 加 golden_task_id——SQLite 不支持 ALTER COLUMN，用 drizzle 的表重建迁移）。黄金题作为"虚拟 pair"经 assignments.kind='golden'/'exam' 混入同一标注流，标注员无法区分。质控配置挂项目 `qc_config`（M1 已有列）。

**Tech Stack:** 同 M1-M3。

**Spec:** `docs/2026-11-25-search-relevance-evaluation-design.md`（§6.3 质控三层、§7 golden 相关表、§13-3 LLM 校准共用黄金题库）

## Global Constraints

- **qc_config**（项目级 JSON，全部有默认值，PATCH /api/projects/:id 可改）：
  ```json
  { "goldenMixRatio": 0.05, "examSize": 30, "examPassScore": 0.85,
    "breaker": { "consecutiveWrong": 2, "windowSize": 20, "minAccuracy": 0.7, "action": "alert" },
    "resampleRatio": 0.10, "kappaThreshold": 0.6 }
  ```
  `breaker.action`: `'alert'`（仅 QC 报表标红）| `'suspend'`（自动暂停派单）。
- **黄金题语义**：项目级题库，PM/专家从定稿判定挑选入库（grade + rationale）；标注员不可见；`use_count` 记录使用次数防记忆。黄金题以 assignment（kind='golden'，pair_id=null，golden_task_id 关联）混入 tasks/next 流，呈现与普通任务无异。
- **准入**：未通过考试的 rater 角色用户调用 tasks/next → `200 { task: null, qualification: 'required' }`（前端据此引导去考试页）；考试 = examSize 道黄金题（题池不足时全量），逐题提交（kind='exam'），答完出分，≥ examPassScore 通过写入 rater_qualifications(status='qualified')；未通过可补考（新考试）；被熔断 suspend 后 status='suspended' 同样被拦截（`qualification: 'suspended'`）。
- **取题收紧（M2 遗留收口）**：tasks/next 从"任何登录用户"收紧为——须持有本项目 rater（或 tenant_admin/project_manager）membership 且资格 qualified。arbitration 端点资格不变（角色门槛已在）。
- **熔断**：黄金题作答后检查——连续错 consecutiveWrong 题 或 最近 windowSize 题内准确率 < minAccuracy → 按 action 执行：alert=仅记录（QC 端点暴露 breaker_events），suspend=资格置 suspended 且当前未提交的普通 assignment 不受影响（已完成判定仍有效）。
- **Kappa**：按轮次对双 human judgments 的 pair 计算——observed agreement 与 Cohen's Kappa（多分类边际分布）；pair 数 <5 时返回 `kappa: null`（样本不足）。`GET /api/rounds/:id/qc` → `{ totalJudged, agreed, agreementRate, kappa, golden: { served, correct, accuracy }, breakerEvents: [...], thresholdBreached: boolean }`。
- **抽样重评**：`POST /api/rounds/:id/resample`（PM/admin，轮次 done）→ 从 reuse_flag=0 的 finalized pair 中按 resampleRatio 随机抽（至少 1 对），为每对创建 resample assignment（kind='resample'）派给**未参与该 pair 初评与仲裁**的 qualified rater；无可用 rater → 该对跳过并计入 skipped。resample 任务在 tasks/next 中与普通任务同样呈现。
- **翻案回流**：resample 提交 → judgments(source='resample') + resample_records(original_grade=当时 active 标签 grade, regrade, overturned=二者不等)；overturned 时 pair.status='arbitration'（清除 finalized 由仲裁重新终裁——**轮次状态允许 done→arbitrating 回退**，syncRoundStatus 扩展），仲裁终裁走既有 M2/M3 路径（产生新 gold_label 版本）。
- **盲态不破**：黄金题/重评任务与普通任务在响应形状上完全一致（不返回 kind 标识——题在派发时种类已定但标注员不可知）；QC 数据仅 PM/admin 可见。
- 既有 M1-M3 测试不回退；Conventional Commits；TDD；前端文案全走语言包。

## Review Focus

1. **黄金题不可识别**：tasks/next 对黄金题与普通任务的响应字段集必须逐键相同（递归扫描测试）；不含任何 golden 标识字段。
2. **exam/golden/resample 不污染业务指标**：这三种 kind 的 judgment 不影响 pair 状态机（golden/exam 无 pair；resample 不写 gold_label、仅写 resample_records）；轮次 progress 计数只算 kind='initial'。
3. **准入拦截**：未考试/未通过/已暂停的 rater 拿不到普通任务；通过后立即可取。
4. **翻案回流的轮次状态**：done →（翻案）→ arbitrating →（仲裁终裁）→ done 的回退与再完结路径闭合，gold_label 版本正确 +1。
5. **Kappa 正确性**：用手算可验证的小样本（如 4 pair 全一致 → kappa=1；已知边际分布的混合样本 → 精确到小数点后 2 位断言）。

---

### Task 1: 迁移 0005 + assignments 表重建

**Files:**
- Modify: `packages/worker/src/db/schema-judging.ts`（新表 + assignments 改造）
- Create: `packages/worker/drizzle/0005_*.sql`
- Test: `packages/worker/test/schema-judging.test.ts`（追加）

**Interfaces:**
- Produces（逐字列定义）：
  - `golden_tasks`: id pk, project_id→projects, query_id→queries, product_id text notnull, grade integer notnull, rationale text notnull, use_count integer notnull default 0, active integer notnull default 1, created_at
  - `golden_results`: id pk, golden_task_id→golden_tasks, user_id→users, assignment_id→assignments null, grade integer notnull, correct integer notnull, context text notnull（'exam'|'in_task'）, created_at
  - `rater_qualifications`: id pk, project_id, user_id, status text notnull default 'qualified'（'qualified'|'suspended'）, exam_score real null, qualified_at, suspended_at null, suspend_reason text null；唯一 `(project_id, user_id)`
  - `resample_records`: id pk, round_id→eval_rounds, pair_id→pairs, original_grade integer notnull, regrade integer notnull, overturned integer notnull, created_at
  - `assignments` 重建：pair_id 改 nullable，新增 `golden_task_id text null → golden_tasks.id`，kind 枚举扩展 `'initial'|'resample'|'exam'|'golden'`；`(pair_id, user_id)` 唯一索引调整为部分唯一 `WHERE pair_id IS NOT NULL`；judgments.source 枚举扩展 `'resample'`（TS 层）。

- [ ] **Step 1: 写失败测试**：新表读写；assignments 重建后既有 initial assignment 行保留（迁移带数据）；kind='golden' 且 pair_id=null 的 assignment 可插入；部分唯一索引行为（同 user 同 golden_task 可多次 exam）。
- [ ] **Step 2-4:** 跑失败 → drizzle-kit generate（确认 0005 含 assignments 表重建与数据拷贝 SQL；若 drizzle-kit 产出的重建有数据丢失风险，手工修正迁移并说明）→ 应用 → 跑通过（含 M1-M3 全量不回退）
- [ ] **Step 5: 提交** — `feat: add QC schema and rebuild assignments for golden tasks`

---

### Task 2: 黄金题库管理 API

**Files:**
- Create: `packages/worker/src/routes/golden.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/golden.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/projects/:id/golden-tasks`（PM/admin）→ `{ items: [{ id, query_text, product: { title, category, image_url, price, attrs }, grade, rationale, use_count, active, created_at }] }`（query_text 经 query_id join；商品信息取该项目该商品最近快照）
  - `POST /api/projects/:id/golden-tasks` body `{ query_id, product_id, grade, rationale }`（grade 合法、rationale 必填）；从定稿判定一键入库的便捷变体 `{ from_pair_id }`（自动带出 query/product/grade，rationale 仍必填）
  - `PATCH /api/projects/:id/golden-tasks/:tid`（active 上下架、rationale 修改）
  - `DELETE` 不做（下架即 inactive，保留 golden_results 引用完整性）
- 角色：PM/admin；rater/arbitrator 403。

- [ ] **Step 1: 写失败测试**：CRUD 全流程、grade 越界 400、rationale 空 400、from_pair_id 自动带出、rater 403、跨租户 404。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add golden task bank API`

---

### Task 3: 准入考试流程 API

**Files:**
- Create: `packages/worker/src/routes/exam.ts`
- Create: `packages/worker/src/judging/qualification.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/exam.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // qualification.ts
  export async function getQualification(db, projectId, userId): Promise<'qualified'|'required'|'suspended'>;
  ```
  - `POST /api/projects/:id/exam/start`（rater 或任意登录用户）→ 从题库抽 min(examSize, 池大小) 道 active 黄金题创建 kind='exam' assignments → `{ exam: { total } }`；题库为空 → 409 `golden_pool_empty`；已有进行中的 exam → 返回现有（幂等）
  - `GET /api/projects/:id/exam/next` → `{ question: { assignment_id, query, product } }` | `{ question: null, result: { score, passed, total, correct } }`（全部答完时计分：correct/total ≥ examPassScore → qualified 写 rater_qualifications；不通过可重新 start）
  - exam 提交复用判分提交端点语义但走专用路径：`POST /api/exam/:assignmentId/submit { grade, reason? }`——写 golden_results(context='exam') + golden_tasks.use_count+1；**不触碰 pairs/labels**；答错不实时告知（防试探），考完出分
- 黄金题商品信息同样取最近快照呈现。

- [ ] **Step 1: 写失败测试**：start 幂等/空池 409；逐题作答到出分（passed/failed 两路径）；补考；use_count 递增；答题不产生 judgment/pair 副作用（Review Focus 2）；exactly examSize 与题池不足两情形。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add rater qualification exam`

---

### Task 4: 取题收紧 + 黄金题混入 + 熔断

**Files:**
- Modify: `packages/worker/src/routes/tasks.ts`（资格门禁 + 混入 + golden 提交路径）
- Create: `packages/worker/src/judging/breaker.ts`
- Modify: `packages/worker/src/routes/judgments.ts`（kind 分流）
- Test: `packages/worker/test/tasks.test.ts`（追加/修改）、`packages/worker/test/breaker.test.ts`

**Interfaces:**
- Consumes: Task 3 `getQualification`
- Produces:
  - tasks/next 门禁：无本项目 rater/admin/PM membership → 403；membership 有但资格非 qualified → `200 { task: null, qualification: 'required'|'suspended' }`
  - 混入：派普通题前以 goldenMixRatio 概率尝试派黄金题（题库有 active 且该用户近 30 天未答过此题；取满足条件中 use_count 最低者）——创建 kind='golden' assignment，**响应形状与普通任务逐键相同**（assignment_id + query + product + grading，不暴露 kind）
  - 提交分流：submit 端点按 assignment.kind 分支——'golden' → 写 golden_results(context='in_task', correct=与标准答案比对) + use_count+1 + 返回 `{ result: 'recorded' }`（不暴露对错）；然后跑 `checkBreaker(db, projectId, userId, qcConfig)` → 触发时按 action 执行（suspend 写 rater_qualifications + suspend_reason；alert 仅记录）
  - `breaker.ts`：`checkBreaker(...) → { triggered: boolean, reason?: 'consecutive'|'window' }`（纯查询逻辑）；alert 事件经 QC 端点暴露（Task 6 消费——breaker 触发事实可从 golden_results + qualifications 推导，不落额外表，在 QC 端点计算）
- **M2 既有测试适配**：原"任何登录用户可取题"的测试须改为先建 rater membership + qualified 资格（测试夹具提供 `makeQualifiedRater` 助手）。

- [ ] **Step 1: 写失败测试**：资格门禁三态；黄金题响应与普通任务递归字段集相等（Review Focus 1）；混入概率=1 配置下必出黄金题、=0 必不出；答错连续 2 题触发熔断（suspend 与 alert 两配置）；golden 提交不影响 pair/label（Review Focus 2）；M2 派单测试改造后仍通过。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: gate task dispatch by qualification and mix golden tasks with breaker`

---

### Task 5: 一致率 + Kappa + QC 端点

**Files:**
- Create: `packages/worker/src/judging/kappa.ts`、`packages/worker/src/routes/qc.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/qc.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // kappa.ts
  export function cohensKappa(pairs: Array<[number, number]>): number | null; // <5 对 → null
  ```
  - `GET /api/rounds/:id/qc`（PM/admin）→ `{ totalJudged, agreed, agreementRate, kappa, kappaThresholdBreached, golden: { served, correct, accuracy }, suspendedRaters: [{ user_id, name, reason }], alerts: [{ user_id, reason, at }] }`（totalJudged/agreed 只计 kind='initial' 的双评 pair；golden 统计本论次时间窗内 in_task 结果；alerts = 熔断触发记录，经 golden_results 窗口推导 + qualifications 状态）
- Kappa 多分类边际公式（Stanford IR 口径）；测试用手算样本锁定（Review Focus 5）。

- [ ] **Step 1: 写失败测试**：全一致 kappa=1；已知混合样本精确断言；<5 对 null；QC 端点字段与口径（golden 统计、熔断名单）；rater 403。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add agreement rate, Cohen kappa and QC endpoint`

---

### Task 6: 抽样重评（触发 + 呈现 + 翻案回流）

**Files:**
- Create: `packages/worker/src/routes/resample.ts`
- Modify: `packages/worker/src/routes/tasks.ts`（resample 任务呈现）、`src/routes/judgments.ts`（resample 提交路径）、`src/judging/round-status.ts`（done→arbitrating 回退）、`src/index.ts`
- Test: `packages/worker/test/resample.test.ts`

**Interfaces:**
- Produces:
  - `POST /api/rounds/:id/resample`（PM/admin，轮次 done 否则 409 `round_not_done`；重复触发幂等——已有未完成 resample assignment 时返回现有计数）→ `{ sampled, skipped }`
  - 抽样：reuse_flag=0 且 finalized 的 pair 中按 resampleRatio 随机（至少 1；不足则全量）；候选 rater = 本项目 qualified 且未参与该 pair 任何 assignment/ arbitration；无人 → skipped
  - resample 呈现：tasks/next 优先返回本人的 resample assignment（响应形状与普通任务逐键相同）
  - resample 提交：judgment(source='resample') + resample_records（original_grade=当时 active 标签）；overturned → pair.status='arbitration' + syncRoundStatus 支持 done→arbitrating 回退；仲裁终裁走既有路径（新 gold_label 版本）
- 仲裁员对回流 pair 的自我仲裁防护沿用 M2 规则（初评+重评者都不得仲裁该 pair——扩展：judgments source IN ('human','resample') 的 judge 都排除）。

- [ ] **Step 1: 写失败测试**：触发条件与幂等；抽样只抽 fresh（reuse_flag=0）；参与者排除（初评者/仲裁者拿不到自己重评）；翻案 → 回流仲裁 → 终裁新版本 + 轮次回退再完结（Review Focus 4）；未翻案不改变任何标签；resample 不计入双评决议与 progress（Review Focus 2）。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add sampling re-evaluation with overturn reflow`

---

### Task 7: 前端——黄金题库管理 + 标注员考试页

**Files:**
- Create: `packages/web/src/pages/GoldenBankPage.vue`、`packages/web/src/pages/ExamPage.vue`
- Modify: `packages/web/src/router.ts`、`AppLayout.vue`、`locales/zh-CN.ts`、RatingPage/store（资格拦截引导）

**Interfaces:**
- Produces: `/projects/:id/golden`（PM/admin：题库表格 + 入库对话框（手动或从定稿 pair 选）+ 上下架）；`/exam`（考试页：进度 x/30、判分界面复用标注台组件、考完出分页 passed/failed + 补考入口）；tasks/next 返回 qualification='required' → 标注台显示引导卡"前往考试"；'suspended' → 暂停说明卡。

- [ ] **Step 1: 实现**（无单测要求；文案全走语言包）
- [ ] **Step 2: 验证** `pnpm -r test` 绿 + build 绿
- [ ] **Step 3: 提交** — `feat: add golden bank management and exam pages`

---

### Task 8: 前端——QC 面板 + 重评触发

**Files:**
- Modify: `packages/web/src/pages/RoundDetailPage.vue`（QC 面板：一致率/Kappa/黄金题命中率/熔断名单 + "抽样重评"按钮（done 轮次）与重评状态展示）
- Modify: `locales/zh-CN.ts`

**Interfaces:**
- Consumes: Task 5/6 API
- Produces: 轮次详情 QC 区（PM/admin 可见）：一致率与 Kappa（低于阈值标红）、黄金题准确率、被暂停标注员名单；done 轮次显示"发起抽样重评"（确认对话框 + 结果 sampled/skipped）与翻案记录列表（resample_records 经新 GET 端点或 qc 端点扩展——实现者选 qc 端点扩展并在报告中说明）。

- [ ] **Step 1: 实现**
- [ ] **Step 2: 验证** 测试绿 + build 绿
- [ ] **Step 3: 提交** — `feat: add QC panel and resample trigger UI`

---

### Task 9: 端到端走查 + 文档

**Files:**
- Modify: `README.md`（M4 功能节：三层质控、准入考试、熔断、抽样重评、Kappa）

**Interfaces:**
- Produces: 走查证据——建题库（≥5 题）→ 新标注员未考试被拦截 → 考试通过 → 正常双评（混入黄金题验证不可识别）→ 连续答错熔断 → QC 面板数据正确 → 轮次 done → 抽样重评 → 制造翻案 → 回流仲裁 → 终裁新版本 → 轮次再 done。

- [ ] **Step 1: 走查**（curl/脚本 + 证据存档）
- [ ] **Step 2: README + 提交** — `docs: add M4 QC walkthrough evidence and readme`

---

## Self-Review 记录

- **Spec 覆盖**：§6.3 三层质控（黄金题 T2/3/4、Kappa T5、抽样重评 T6）+ 准入收紧（T4）+ §7 golden/resample 表（T1）✅
- **类型一致性**：getQualification/checkBreaker/cohensKappa 签名与 QC 契约跨任务一致 ✅
- **Review Focus 落点**：1→T4 字段集扫描；2→T3/T4/T6 副作用测试；3→T4 门禁三态；4→T6 回退闭环；5→T5 手算样本 ✅
- **已知限制**：breaker 的 alert 事件不落表（由数据推导）；黄金题"近 30 天未答"去重为简单窗口；exam 不防泄题（内部团队假设）。
- **M2 测试适配成本**：T4 会改动 M2 派单测试的前置夹具（资格化助手），属计划内改动而非回归。
