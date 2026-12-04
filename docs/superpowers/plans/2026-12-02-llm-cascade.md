# LLM 级联评审模式（llm_cascade）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增第四种评审模式 `llm_cascade`：主力模型全量初评、兜底模型按触发器（置信度/切片/审计流）复评、分歧走现有人工仲裁；配套质量网——校准升级（weighted κ + ECE + 置信度硬门禁）、LLM 推翻率熔断、cascade 轮次自动分层抽检、路由报表，让用户在可验证质量的前提下省 token。

**Architecture:** 路由决策落库为新表 `llm_cascade_routings`（每 pair 一行，单双票可回溯）；`resolvePairVotes` 扩展 cascade 感知（1 票 + finalize_single → 定稿），所有恢复路径因此天然幂等；置信度经输出契约可选字段 `confidence` 传递（先理由后置信）；校准 run 完成时计算 κ/ECE/门禁并落库（compute-on-read 的唯一例外）；自动抽检核心抽为 `judging/resample-core.ts` 供路由与 HTTP 层共用。

**Tech Stack:** 同 M1-M8（Cloudflare Workers + D1/drizzle + Queues + Hono + zod；web Vue3 + vitest；worker @cloudflare/vitest-pool-workers）。

**Spec:** `docs/superpowers/specs/2026-12-02-llm-cascade-design.md`（已定稿；§5 数据模型、§6 核心流程、§7 API、§11 验收要点）

## Global Constraints

- **既有三模式逐字节不变**：human/human_llm/llm_panel 的入队、汇合、仲裁、降级行为与全部既有测试不回退；cascade 逻辑全部以 `mode === 'llm_cascade'` 为分支条件。
- **崩溃恢复契约（spec §6.2）**：主票 job 的 `markJob(success)` 必须在 routing 行写入与兜底 job 创建**之后**；路由判定读取 `judgments` 中实际落库的主票（非本次 LLM 调用返回值）；routing 行 `onConflictDoNothing`、兜底 job 按 `llm_jobs(round,pair,config)` 唯一键去重——全部写操作可安全重放。
- **硬门禁（spec §6.2 触发器 1）**：置信度触发要求存在 `run.model = config.model AND run.prompt_version = config.prompt_version` 的最新 done 校准 run 且 `confidence_gate = 1`；无匹配 run（未校准/换模型/改模板）→ 触发器禁用。κ 不达标只做 UI 警告（软门禁）。
- **确定性抽样（spec §6.2）**：审计流 `SHA-256("{pairId}|{roundId}")`、新类目 `SHA-256("{pairId}|{roundId}|newcat")`，取摘要前 4 字节按大端 uint32 / 2^32 映射 [0,1)；禁止运行时随机。
- **严格输出契约**：confidence 缺失 → null；存在则必须是 [0,1] 的 JSON number，否则 `invalid_response`，不产生脏票。契约键序 `{"grade","reason","confidence"}`。
- **双盲**：judging/routing 配置、路由报表仅管理角色可见（沿用 `canSeeLlmRoundMetadata`）；评分员可见的任何响应不得含 routing/cascade 字段。
- **D1/队列上限**：插入分块 ≤9 行/句（11 绑定列模式）、queue sendBatch ≤100 条；`llm_cascade_routings.secondary_job_id` **不设 FK**（fallback 会删 llm_jobs 行）。
- **compute-on-read 例外**：仅校准 run 的 kappa/ece/confidence_gate 三列在 run 完成时落库；其余报表维持现算。
- Conventional Commits；TDD（先失败测试后实现）；前端文案全走语言包（zh-CN）。

## Review Focus

1. **崩溃恢复死锁**：主票 vote 已插但 success 未标时进程崩溃 → 重投必须收敛（不重复建兜底 job、不产生第二张三票、不死锁）；success 已标后重投只重跑 `resolvePairVotes`。
2. **硬门禁绕过**：配置换 model（PATCH 不 bump prompt_version）后旧校准 run 不得作为门禁依据；无 confidence 输出的旧模板配置 → 置信度触发静默跳过、切片/审计不受影响。
3. **fallback 逃逸舱**：cascade 升级 pair 的兜底 job 失败后 PM 调 `annotate/fallback` → 正常降级双人（routing 行不得因 FK/状态阻塞）。
4. **抽样边界**：audit_ratio/new_category_ratio 取 0（全不触发）与 1（全触发）时行为正确；同一 (pair, round) 重复判定结果一致。
5. **单票 gold 可回溯**：finalize_single 的 gold source='llm' 且 routing 行存在；报表 token 节省 = 单票定稿数/总 pair 数，与 routing 行一致。

---

### Task 1: 迁移 0015 + 输出契约 confidence + weighted κ

**Files:**
- Modify: `packages/worker/src/db/schema-judging.ts`（judgments 加 `confidence`；新增 `llmCascadeRoutings`）、`packages/worker/src/db/schema.ts`（llmCalibrationItems 加 `confidence`；llmCalibrationRuns 加 `kappa`/`ece`/`confidenceGate`）
- Create: `packages/worker/drizzle/0015_*.sql`
- Modify: `packages/worker/src/llm/prompt.ts`（默认模板末行）、`packages/worker/src/llm/provider.ts`（parseAnnotateResponse）、`packages/worker/src/judging/kappa.ts`
- Test: `packages/worker/test/llm-provider.test.ts`（追加）、`packages/worker/test/kappa-weighted.test.ts`（新建）、`packages/worker/test/schema-cascade.test.ts`（新建）

**Interfaces:**
- Produces:
  - `parseAnnotateResponse(content: string, maxGrade: number): { grade: number; reason: string; confidence: number | null }`（confidence 缺失→null；非 [0,1] JSON number → LlmError('invalid_response')）
  - `weightedCohensKappa(pairs: Array<[number, number]>, maxGrade: number): number | null`——线性权重 `w = 1 - |a-b|/maxGrade`；`po = Σw(agree)/n`，`pe = Σ_c Σ_d w(|c-d|)·shareA_c·shareB_d`；n<5 或 pe=1 → null（沿用 cohensKappa 约定）
  - `llmCascadeRoutings` 表（spec §5.3：pair_id PK、round_id、decision enum('finalize_single','escalate')、triggers text JSON、primary_confidence real null、secondary_job_id text null **无 FK**、note text null、created_at；索引 `(round_id, decision)`）
  - judgments.confidence real null；llm_calibration_items.confidence real null；llm_calibration_runs.kappa/ece real null、confidence_gate integer null
  - 默认模板末行（spec §6.3 原文）：`请只输出一个 JSON 对象，不要输出任何其他内容：{"grade": <0 到 {{max_grade}} 之间的整数>, "reason": "<一句话理由>", "confidence": <0 到 1 之间的小数，表示你对该评分的把握>}`

- [ ] **Step 1: 写失败测试**：parseAnnotateResponse（带 confidence 正常解析、缺失→null、0/1 边界、-0.1/1.1/"high"→invalid_response）；weightedCohensKappa（完全一致=1、相邻档分歧 > 跨档分歧、n<5→null、单一档位 pe=1→null、与 cohensKappa 在同分布下符号一致）；schema（llm_cascade_routings 读写、pair_id 唯一、judgments.confidence 可空写入、校准两表新列可空）
- [ ] **Step 2:** `cd packages/worker && pnpm vitest run test/llm-provider.test.ts test/kappa-weighted.test.ts test/schema-cascade.test.ts` 确认失败
- [ ] **Step 3:** 实现 + `pnpm drizzle-kit generate` 产出 0015（人工核对：既有表 ALTER 增量保留数据）+ 应用迁移
- [ ] **Step 4:** 测试通过且全量 `pnpm test` 基线不回退
- [ ] **Step 5: 提交** — `feat: add cascade routing schema and confidence contract`

---

### Task 2: judging 配置扩展与主力入队

**Files:**
- Modify: `packages/worker/src/llm/enqueue.ts`（RoundJudging/parseRoundJudging/DEFAULT_CASCADE_ROUTING/cascade 只排主力）、`packages/worker/src/routes/rounds.ts`（judgingSchema/isValidJudging/human_votes_required 映射）
- Test: `packages/worker/test/llm-enqueue.test.ts`（追加）、`packages/worker/test/rounds-cascade.test.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的 schema
- Produces:
  - `interface CascadeRouting { confidence_threshold: number; audit_ratio: number; confidence_trigger: boolean; new_category_ratio: number; slice_categories: string[] }`
  - `DEFAULT_CASCADE_ROUTING: CascadeRouting` = `{ confidence_threshold: 0.8, audit_ratio: 0.1, confidence_trigger: true, new_category_ratio: 1.0, slice_categories: [] }`
  - `RoundJudging { mode: "human"|"human_llm"|"llm_panel"|"llm_cascade"; llm_config_ids: string[]; routing: CascadeRouting }`——parseRoundJudging 对老轮次/非 cascade 模式返回 `DEFAULT_CASCADE_ROUTING` 填充的 routing；routing 各字段缺失/越界逐项回退默认（parseQcConfig 同款防御风格）
  - 校验（rounds.ts handler）：cascade 恰 2 个不同 enabled 本项目 config（400 `invalid_llm_config`）；routing zod：`confidence_threshold ∈ (0,1]`、`audit_ratio/new_category_ratio ∈ [0,1]`、`slice_categories ≤ 50 项`
  - `human_votes_required` 映射：cascade → 0（与 llm_panel 同）；`enqueueLlmJobs` 对 cascade 只为 `llm_config_ids[0]`（主力）建 job

- [ ] **Step 1: 写失败测试**：parseRoundJudging（cascade 完整 routing、缺 routing 补默认、越界字段回退、老轮次无 judging 键→human+默认 routing）；创建轮次（cascade 合法→201 且 config 落库；1 个 id/2 个相同 id/跨项目 config/disabled config→400；routing 越界→400）；enqueue（cascade 轮次 pending pairs × 仅主力建 job，兜底无 job；llm_panel 行为不变）
- [ ] **Step 2:** 跑测试确认失败
- [ ] **Step 3:** 实现
- [ ] **Step 4:** 测试通过且全量基线不回退
- [ ] **Step 5: 提交** — `feat: add llm_cascade judging mode and primary-only enqueue`

---

### Task 3: 路由核心 + consumer 接入 + 单票定稿

**Files:**
- Create: `packages/worker/src/llm/routing.ts`
- Modify: `packages/worker/src/llm/annotate-consumer.ts`（主票后路由 + 恢复契约重排）、`packages/worker/src/judging/votes.ts`（cascade 单票定稿分支）
- Test: `packages/worker/test/llm-routing.test.ts`（新建）、`packages/worker/test/llm-annotate.test.ts`（追加）、`packages/worker/test/votes.test.ts`（追加）

**Interfaces:**
- Consumes: Task 1 `llmCascadeRoutings`/confidence；Task 2 `CascadeRouting`/`parseRoundJudging`
- Produces:
  - `hashToUnitInterval(input: string): Promise<number>`（SHA-256 前 4 字节大端 uint32 / 2^32）
  - `type RoutingTrigger = "confidence" | "slice" | "audit"`
  - `interface RoutingDecision { decision: "finalize_single" | "escalate"; triggers: RoutingTrigger[] }`
  - `decideCascadeRouting(args: { pairId: string; roundId: string; confidence: number | null; routing: CascadeRouting; confidenceGatePassed: boolean; category: string | null; knownCategories: ReadonlySet<string> }): Promise<RoutingDecision>`——纯函数（除 hash）；触发器语义按 spec §6.2（置信度需 gate；slice_categories 命中即中；新类目按 new_category_ratio 抽样；审计流独立判定；triggers 记录全部命中项）
  - `getConfidenceGatePassed(db: DrizzleDb, config: { id: string; model: string; promptVersion: number }): Promise<boolean>`——存在 model+prompt_version 匹配的最新 done run 且 confidence_gate=1
  - consumer 主票流程（cascade 且 job.llmConfigId===judging.llm_config_ids[0]）：vote 插入 → **重查库存主票**（grade/confidence）→ decideCascadeRouting → 写 routing 行（onConflictDoNothing）→ escalate 时：兜底 config 可用（存在且 enabled）→ 建兜底 job（existing-jobs 去重）+ 队列消息；不可用 → routing 行落 finalize_single + note='secondary_unavailable' → `markJob(success)` → `resolvePairVotes`（**success 标记在路由与建 job 之后**，Global Constraints 恢复契约）
  - `resolvePairVotes` cascade 分支：votes=1 且 mode=cascade 且 routing.decision='finalize_single' → `finalizePair(db, pairId, grade, 'llm')` 返回 'agreed'；votes=1 且（escalate 或无 routing 行）→ 现有 waiting 逻辑

- [ ] **Step 1: 写失败测试**：hashToUnitInterval（确定性、值域 [0,1)、不同盐不同序列）；decideCascadeRouting 判定矩阵（高置信无触发→finalize_single；低置信+gate→escalate['confidence']；低置信无 gate→不触发；重点类目→['slice']；新类目 ratio=1 全触发/ratio=0 全不触发/中间值确定性；audit 命中→['audit']；多触发器叠加）；getConfidenceGatePassed（无 run→false；gate=1→true；model 不匹配→false；prompt_version 不匹配→false）；votes（cascade 1 票 finalize_single→定稿 source='llm'；1 票 escalate→waiting；2 票一致/分歧走原逻辑）；consumer 集成（stub provider 低置信→主+兜底两 job 两票；高置信→单票定稿；兜底 disabled→finalize_single+note；重投→不重复建 job 不多票；success 后重投→仅重跑 resolution）
- [ ] **Step 2:** 跑测试确认失败
- [ ] **Step 3:** 实现（consumer 重排注意：routing/建 job 的 D1 失败属系统性错误外抛 retry，与 phase-2 语义一致）
- [ ] **Step 4:** 测试通过且全量基线不回退
- [ ] **Step 5: 提交** — `feat: add cascade routing decision and single-vote finalization`

---

### Task 4: 校准升级（confidence 落库 + κ/ECE/门禁 + 端点字段）

**Files:**
- Create: `packages/worker/src/llm/calibration-metrics.ts`
- Modify: `packages/worker/src/llm/annotate-consumer.ts`（golden 分支：存 confidence；run 完成时计算落库）、`packages/worker/src/routes/llm-calibrations.ts`（serializeRun 增字段 + 明细增分档）
- Test: `packages/worker/test/calibration-metrics.test.ts`（新建）、`packages/worker/test/llm-calibrations.test.ts`（追加）

**Interfaces:**
- Consumes: Task 1 `weightedCohensKappa`、新列；Task 3 consumer 结构
- Produces:
  - `CONFIDENCE_GATE_MAX_ECE = 0.15`
  - `computeEce(items: Array<{ confidence: number | null; correct: number | null }>, bucketCount = 10): number | null`——只用 confidence 与 correct 均非 null 的项；覆盖率（有效项/总项）<0.5 → null；等宽桶 [0,0.1)…[0.9,1]，ECE = Σ (|b|/n)·|acc_b − conf_b|
  - `perGradeAccuracy(items: Array<{ expectedGrade: number; correct: number | null }>): Array<{ grade: number; total: number; correct: number; accuracy: number | null }>`
  - run 完成时（全部 item 非 pending 的既有判定处）：`kappa = weightedCohensKappa(items.map(i => [i.expectedGrade, i.llmGrade]), maxGrade)`（llmGrade null 的项剔除；maxGrade 取项目 grading_config.levels-1）；`ece = computeEce(...)`；`confidence_gate = ece === null ? null : ece <= CONFIDENCE_GATE_MAX_ECE ? 1 : 0`——三列落库
  - `serializeRun` 增 `kappa`、`ece`、`confidence_gate`；明细端点增 `per_grade` 数组

- [ ] **Step 1: 写失败测试**：computeEce（完美校准≈0、全过自信>阈值、覆盖率<0.5→null、空 confidence→null）；perGradeAccuracy（分档计数/null llmGrade 剔除）；校准集成（跑完 run → kappa/ece/confidence_gate 落库正确，小手算样本对拍；无 confidence 的旧 item → ece=null、gate=null）；端点（列表含新字段、明细含 per_grade）
- [ ] **Step 2:** 跑测试确认失败
- [ ] **Step 3:** 实现
- [ ] **Step 4:** 测试通过且全量基线不回退
- [ ] **Step 5: 提交** — `feat: add calibration kappa, ECE and confidence gate`

---

### Task 5: LLM 推翻率熔断 + 自动分层抽检

**Files:**
- Create: `packages/worker/src/judging/resample-core.ts`
- Modify: `packages/worker/src/judging/breaker.ts`（parseQcConfig 扩展）、`packages/worker/src/routes/arbitration.ts`（裁决后熔断检查）、`packages/worker/src/routes/resample.ts`（改为薄 HTTP 层）、`packages/worker/src/judging/round-status.ts`（done 翻转自动抽检钩子）
- Test: `packages/worker/test/breaker.test.ts`（追加）、`packages/worker/test/llm-breaker.test.ts`（新建）、`packages/worker/test/resample.test.ts`（追加）

**Interfaces:**
- Consumes: Task 1 `llmCascadeRoutings`；`performance.ts` 的 overturned 口径（抽共享查询）
- Produces:
  - `interface LlmBreakerConfig { windowSize: number; maxOverturnRate: number; action: BreakerAction }`；`DEFAULT_LLM_BREAKER = { windowSize: 50, maxOverturnRate: 0.3, action: "alert" }`；`QcConfig` 增 `llmBreaker`（parseQcConfig 同款逐项防御回退）
  - `checkLlmBreaker(db: DrizzleDb, projectId: string, llmConfigId: string, config: LlmBreakerConfig): Promise<{ triggered: boolean; overturned: number; total: number }>`——该 config 最近 windowSize 次"票被仲裁裁决"的推翻率 ≥ maxOverturnRate 即触发（查询逻辑从 performance.ts overturned_rate 抽取共享）；仲裁提交使 llm 票被推翻后调用：action='alert' → audit_log 写 `llm_breaker.alert`；'suspend' → `llm_configs.enabled=0` + audit_log `llm_breaker.suspend`
  - `runResample(db: DrizzleDb, args: { tenantId: string; projectId: string; roundId: string; qcConfig: string; weightedSingleVote?: boolean }): Promise<{ sampled: number; skipped: number; alreadyInProgress: boolean }>`——从 resample.ts 抽出的核心（在飞守卫/候选/draw/派单逻辑不变）；`weightedSingleVote` 时按 routing 行把单票 pair 权重置 2（加权不放回抽样：重复入池法或 A-Res，builder 择一并注释）
  - round-status.ts：`syncRoundStatus` 的 done UPDATE 命中（changes>0）后，若轮次 mode=cascade 且该轮**从未有过** resample 来源 assignment（一次性守卫，含已完成的历史波次）→ 以 `weightedSingleVote: true` 调 runResample；失败仅 console.error 不影响主流程

- [ ] **Step 1: 写失败测试**：parseQcConfig（llmBreaker 缺省/部分覆盖/越界回退）；checkLlmBreaker（窗口内推翻率超/未超阈值、样本不足 windowSize 不触发）；仲裁集成（推翻 llm 票→alert 写 audit_log；action=suspend→enabled=0）；runResample 抽取后手动端点行为等价（既有 resample 测试不回退）；自动抽检（cascade 轮 done→自动产生 assignment 且单票 pair 占比 > 其自然占比；非 cascade 轮不触发；推翻再 done→不重复触发；在飞守卫）
- [ ] **Step 2:** 跑测试确认失败
- [ ] **Step 3:** 实现
- [ ] **Step 4:** 测试通过且全量基线不回退
- [ ] **Step 5: 提交** — `feat: add llm overturn breaker and auto stratified resample`

---

### Task 6: 路由报表 + QC 扩展

**Files:**
- Create: `packages/worker/src/routes/routing-report.ts`
- Modify: `packages/worker/src/index.ts`（挂载）、`packages/worker/src/routes/qc.ts`（LLM 票一致率 + cascade 计数）
- Test: `packages/worker/test/routing-report.test.ts`（新建）、`packages/worker/test/qc.test.ts`（追加）

**Interfaces:**
- Consumes: Task 1-3 全部
- Produces:
  - `GET /api/rounds/:id/routing-report`（requireRole admin/PM + tenant 校验 + 双盲同款管理视图守卫）→ `{ mode, total_pairs, single_vote, two_vote, escalated, triggers: { confidence, slice, audit }, second_vote_agreement_rate: number | null, audit_disagreement_rate: number | null, secondary_unavailable: number, token_savings: number | null }`；非 cascade 轮次 → 404 `not_cascade_round`；`token_savings = single_vote / total_pairs`（total=0 → null）；`audit_disagreement_rate` = 审计触发的升级 pair 中两票分歧占比（单票错误率的无偏估计）
  - QC 端点：轮次内两票均为 llm 时增返回 `llm: { pairs, agreementRate, kappa } | null`（复用 cohensKappa，人类部分不变）；cascade 轮次增 `cascade: { singleVote, twoVote } | null`；评分员角色访问语义不变

- [ ] **Step 1: 写失败测试**：routing-report（计数与 routing 行一致、triggers 分项、两个 rate 计算、secondary_unavailable 计数、token_savings、非 cascade 404、评分员 403/404）；qc（llm_panel 轮返回 llm 一致率与 κ、cascade 轮返回 single/two 计数、human 轮次字段为 null 且原字段不变）
- [ ] **Step 2:** 跑测试确认失败
- [ ] **Step 3:** 实现
- [ ] **Step 4:** 测试通过且全量基线不回退
- [ ] **Step 5: 提交** — `feat: add cascade routing report and llm qc metrics`

---

### Task 7: Web UI + 文档

**Files:**
- Modify: `packages/web/src/components/RoundCreateWizard.vue`（模式选项 + 主力/兜底选择器 + 路由旋钮）、校准报告相关视图（κ/ECE/门禁状态/分档）、轮次详情（路由报表卡片）、`packages/web/src/locales/`（zh-CN 文案）、`README.md`（模式表第四行）、`docs/2026-11-25-search-relevance-evaluation-design.md`（§4.4 信任阶梯 + §13 决策 #3 补记 cascade）
- Test: `packages/web/src/components/RoundCreateWizard.test.ts`（追加）

**Interfaces:**
- Consumes: Task 2 创建契约、Task 4 校准字段、Task 6 报表端点
- Produces:
  - 建轮向导：模式「AI 级联（省 token）」；两个配置下拉（label「主力模型（便宜、全量）」「兜底模型（强、按需）」，选项为项目 enabled configs，禁止同选）；旋钮：置信度阈值（默认 0.8）、审计比例（默认 10%）、新类目升级比例（默认 100%）、重点类目多选；选型建议文案（spec §8 原文）；主力配置无有效校准时展示警告（不阻塞创建）
  - 校准视图：run 卡片增 κ/ECE/分档准确率；`confidence_gate=0` 显示「置信度触发已自动禁用」+ 原因；κ < kappaThreshold 警告
  - 轮次详情（管理视图）：路由报表卡片（触发率、各触发器占比、第二票一致率、审计流分歧率、token 节省）；评分员视图不渲染
  - README 模式表加 `llm_cascade` 行（票数构成「1 主力 + 按需 1 兜底」、人工成本「单票零人工、分歧仲裁」）；主设计文档 §4.4 阶梯加第四档、§13-3 补记

- [ ] **Step 1: 写失败测试**：向导选择 cascade→出现双选择器与旋钮、同选两配置→校验错误、提交 payload 含 judging.mode='llm_cascade' 与 routing（默认值/自定义值）；非 cascade 模式 payload 不含 routing
- [ ] **Step 2:** `cd packages/web && pnpm vitest run src/components/RoundCreateWizard.test.ts` 确认失败
- [ ] **Step 3:** 实现（文案全走语言包）
- [ ] **Step 4:** 测试通过且 web/worker 全量基线不回退
- [ ] **Step 5: 提交** — `feat: add cascade mode UI, calibration badges and routing report card`

---

## Self-Review 记录

- **Spec 覆盖**：§5 数据模型→T1/T2；§6.1 入队→T2；§6.2 路由+恢复契约→T3；§6.3 契约→T1；§6.4 定稿→T3；§6.5 校准→T4；§6.6 熔断→T5；§6.7 抽检→T5；§6.8 QC→T6；§7 API→T2/T4/T6；§8 UI/文档→T7。无缺口。
- **类型一致性**：`CascadeRouting`（T2 产出）被 T3 消费；`confidence_gate` 列（T1）→ T3 门禁查询 → T4 写入，命名一致；`runResample` 签名 T5 内部自洽。
- **Review Focus 落点**：#1→T3 consumer 集成测试；#2→T3 getConfidenceGatePassed 测试；#3→T3 secondary_unavailable + 既有 fallback 测试不回退；#4→T3 判定矩阵边界；#5→T6 报表一致性测试。
