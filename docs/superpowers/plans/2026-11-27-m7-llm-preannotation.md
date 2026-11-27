# M7 LLM 评分员 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** LLM 作为正式评分员降低人工成本：项目下挂多个 LLM 配置（独立 provider/endpoint/model/api_key/prompt 模板），pair 的"两票制"不变但票可来自人或 LLM；轮次级三模式 human（默认）/human_llm（1 人 + 1 LLM）/llm_panel（2 LLM，一致零人力、分歧进人工盲仲裁）；按配置黄金题校准支撑模型选型。

**Architecture:** 新增 llm_configs（每项目多条）、llm_jobs（逐 pair 逐模型投票状态机）、llm_calibration_runs/items 四表；judgments 加 `source='llm'` + `llm_config_id` 溯源；pairs 加 `human_votes_required`（默认 2，human_llm=1，故障降级回 2）。核心手术：判定汇合逻辑抽为共享函数 `resolvePairVotes`（凑齐 2 票→一致定稿/分歧仲裁），人类提交路径与 LLM 消费者共用；LLM 票经 `llm-annotate` 队列异步产生。Provider 抽象 = 纯函数核心（模板渲染 + 响应解析）+ fetch/AI 执行层；api_key 复用 M6 凭证加密基建。

**Tech Stack:** 同 M1-M6 + Cloudflare Queues（llm-annotate）+ Workers AI binding（可选）。

**Spec:** `docs/2026-11-25-search-relevance-evaluation-design.md`（§4.4 LLM 评分员定位、§6.1 判定状态机、§6.3 黄金题校准集、§6.5 覆盖率报表、§7 llm_configs/judgments/pairs/eval_rounds、§10 llm-annotate 队列、§11 凭证加密、§12-M7 出口标准、§13-3）

## Global Constraints

- **两票制不变（§6.1）**：每个 pair 仍需 2 票定稿；票 = source∈('human','llm') 的 judgments。两票一致 → `finalizePair`（来源：2人='human'、1人+1机='human_llm'、2机='llm'）；分歧 → pair 进 arbitration（人工盲仲裁，来源='arbitration'）。仲裁界面选票扩为 human+llm（`arbitration.ts` 的 `loadHumanJudgments` 当前只过滤 'human'），A/B 匿名不变；LLM 票 judge_id 为 NULL，自我仲裁排除逻辑不受影响。
- **轮次判定模式**：`eval_rounds.config` 增加 `judging: { mode: 'human'|'human_llm'|'llm_panel', llm_config_ids: string[] }`（缺省 `{ mode: 'human', llm_config_ids: [] }`——M1-M6 存量轮次天然等价）。创建校验：human_llm 恰 1 个 id、llm_panel 恰 2 个不同 id；id 必须属于本项目且 enabled（400 `invalid_llm_config`）。pair 创建时（`persistQueryResults`——import 与抓取共用）落 `human_votes_required`：human_llm=1，其余=2。
- **派单**：`tasks.ts` 的 `MAX_ASSIGNMENTS_PER_PAIR` 常量（=2，出现在 pair 选择 having 与 claim INSERT 守卫两处）改为读该 pair 的 `human_votes_required`。"同一 pair 不派同一人两次"等其他约束不变。
- **汇合共享函数**：`judging/votes.ts` 导出 `resolvePairVotes(db, pairId): Promise<'waiting'|'agreed'|'to_arbitration'>`——仅在 pair status∈(pending,rating) 时动作；票数<2 →（pending 则置 rating）返回 'waiting'；=2 → 一致 finalizePair（按票构成定来源）返回 'agreed'，分歧置 arbitration 返回 'to_arbitration'。`judgments.ts` submit 路径改为：插人类票 → 调 resolvePairVotes → 映射响应（waiting→`recorded`、agreed→`agreed`、to_arbitration→`to_arbitration`），**响应契约与 human 模式行为逐字节等价**；syncRoundStatus 调用位置不变。LLM 消费者在写票后也调同一函数。
- **llm_configs**：`{ id, project_id(索引，非唯一), name, provider('openai_compatible'|'workers_ai'), endpoint null, model, api_key null(加密), enabled integer default 1, prompt_template, prompt_version integer default 1, created_at, updated_at }`。api_key 复用 M6 `encryptCredential`/`loadCredentialKey`（`enc:v1:`、CREDENTIAL_KEY、fail-closed 503 `encryption_not_configured`、响应恒 `"••••"`、PATCH 留空=保留旧密文）。**prompt_version 自动留痕**：PATCH 时 prompt_template 变了 → +1，不变则保持。DELETE：有 judgments 引用（FK）或被未 done 轮次 config 引用 → 409 `config_in_use`（可改为 enabled=0）。
- **llm_jobs**：`{ id, round_id, pair_id, llm_config_id, status('pending'|'success'|'failed') default 'pending', attempts default 0, error null, prompt_version(建 job 时快照), created_at, updated_at }`；唯一 `(round_id, pair_id, llm_config_id)`。
- **队列**：wrangler.toml 声明 `llm-annotate` producer（`LLM_ANNOTATE`）+ consumer（max_batch_size 10, max_retries 3）+ `[ai] binding = "AI"`。消息体：`{ kind: 'pair', round_id, pair_id, llm_config_id, job_id }` | `{ kind: 'golden', run_id, golden_task_id }`。index.ts 默认导出的 queue handler 按 `batch.queue` 分发到 search-fetch 与 llm-annotate 两消费者（search-fetch 行为不变）。错误语义同 M6 修复后：消息内业务错误（LLM 调用失败/配置被禁用/数据缺失）记 job failed（attempts+1）并 ack；系统性异常（D1 簿记失败）外抛 `message.retry()`；attempts≥3 永久 failed。**绑定缺失 best-effort**：`env.LLM_ANNOTATE` 未绑定时入队助手 warn 后返回 0，不阻塞导入/抓取主流程。
- **入队钩子（`llm/enqueue.ts` 的 `enqueueLlmJobs(db, env, roundId, pairIds?)`）**：三处共用——① import-results 的 detectReuse 之后；② 抓取消费者 finalizeRoundIfComplete 的 detectReuse 之后；③ 失效重评置回 pending 时（逐 pair）。轮次 mode=human 或配置缺失 → 返回 0；否则为该轮 status='pending' 且无对应 job 的 pair × 轮次所选 config（human_llm 1 个 / llm_panel 2 个）建 job（快照 prompt_version）+ sendBatch，chunk ≤ 90。
- **消费者 pair 分支**：job 非 pending → ack（幂等）；config 被禁用/删除 → 业务失败 `llm_config_unavailable`；pair status ∉ (pending,rating) → success 跳过；调 provider → 条件 INSERT 判定（pair status∈(pending,rating) 且 NOT EXISTS 同 pair+config 的 llm 票）→ job success → `resolvePairVotes` + `syncRoundStatus`。
- **prompt 模板**：变量 `{{query}}`、`{{title}}`、`{{category}}`、`{{price}}`、`{{attrs}}`（JSON 序列化）、`{{grading}}`（由项目 grading_config 生成的中文档位描述）、`{{max_grade}}`；简单 `{{var}}` 替换（不引依赖）；默认模板为后端常量（中文、末行要求只输出 `{"grade": int, "reason": string}`）。响应解析：剥 markdown fence → 提取第一个 `{...}` → JSON.parse → grade 须为 0..max_grade 整数、reason 缺省 ""；失败 → LlmError('invalid_response')（业务错误，不产生脏票）。
- **LLM 调用**：openai_compatible → POST `{endpoint 去尾斜杠}/chat/completions`，body `{ model, messages:[{role:'user',content:prompt}], temperature: 0 }`，有 api_key 加 `Authorization: Bearer`；**30s 超时且 timer 覆盖到 body 读取完成**（M6 终审教训）；!ok → LlmError('http_error')（含状态码，不含 key/请求体）；结构异常 → invalid_response。workers_ai → `env.AI.run(model, { messages })` 取 `response` 字段；binding 缺失 → LlmError('not_configured')。错误消息永不含 api_key。
- **test 端点**：`POST /api/projects/:id/llm-configs/:cid/test`（PM/admin）body `{ query_text, product: { title, category?, price?, attrs? } }` → 实跑一次 `{ ok: true, grade, reason }` | `{ ok: false, error: { code, message } }`（不落库；经模块级 `setLlmFetchImpl` 测试缝）。
- **重试与降级**：`POST /api/rounds/:id/annotate/retry`（PM/admin）→ 重置 failed + 超龄 pending（10 分钟，STALE_PENDING_MINUTES=10）llm_job 并重投（503 queue_not_configured 在重置前；`{ retried }`）。`POST /api/rounds/:id/annotate/fallback`（PM/admin）→ 对该轮 status∈(pending,rating) 且 0 票（无 human 无 llm 票）且有 failed job 的 pair：`human_votes_required`=2、删除其全部 llm_jobs（幂等；响应 `{ demoted }`）——此后正常派双人，**轮次不因 LLM 故障死锁**。progress 端点扩展 `llm: { total, pending, success, failed } | null`。
- **覆盖率（§6.5）**：`resolveRoundGrades` 的票解析从只看 'human' 扩为 human+llm（定稿 grade 解析不变——一致票等值任取；arbitration > reused 优先级不变）；source 推导：仲裁 → 'arbitration'，复用 → 'reused'，2 人 → 'human_agreed'，1人+1机 → 'human_llm'，2 机 → 'llm'。metrics 路由 coverage 桶改为 `{ reused, human_agreed, human_llm, llm, arbitration, resample_overturns }`（替换 M5 预留的 llm_confirmed——v1.0.0 未发布，允许 API 变更）。
- **黄金题校准（§6.3，按模型）**：`POST /api/projects/:id/llm-configs/:cid/calibrations`（PM/admin；409 `llm_disabled` / 409 `calibration_running`（该 config 已有 running run）/ 400 `no_golden_tasks`）→ 建 run（快照 model+prompt_version）+ 全部 active 黄金题 pending items + 逐题入队 golden 消息。消费者 golden 分支：取题（query 文本 + 该项目该 product 最新快照；缺快照 → item failed `snapshot_not_found`）→ 调 LLM → 写 item（llm_grade、correct、reason）；run 内全部 item 非 pending → run 置 done。读取：`GET /api/projects/:id/llm-calibrations`（列表 join config 名称/模型，accuracy 现算）+ `GET /api/projects/:id/llm-calibrations/:rid`（明细）。无单题重试（失败重开新 run）。
- **llm_calibration_runs/items**：runs `{ id, project_id, llm_config_id, status('running'|'done'), prompt_version, model, created_at, updated_at }`；items `{ id, run_id, golden_task_id, status('pending'|'done'|'failed') default 'pending', attempts default 0, expected_grade, llm_grade null, correct null, reason null, error null, created_at, updated_at }`；items 唯一 `(run_id, golden_task_id)`。
- 既有 M1-M6 行为与测试不回退（尤其 M2 判定核心与 M4 质控：Kappa 只认 human 票，llm 轮次人票不足时返回空不崩溃）；Conventional Commits；TDD；前端文案全走语言包（zh-CN）。

## Review Focus

1. **M2 行为等价（human 模式）**：两票制重构后纯人类路径逐字节等价——submit 响应契约（recorded/agreed/to_arbitration）、派单上限 2、仲裁选票与匿名、双盲约束、既有 446 测试全绿。
2. **汇合竞态**：人票与 LLM 票并发到达同一 pair（人类提交与 LLM 消费者同时）→ 恰一次定稿/仲裁（finalizePair 单 batch + pair status 守卫）；消息重投不产生第三票。
3. **双盲不破**：人类提交响应、任务详情、仲裁展示不暴露票的来源身份（仲裁 A/B 匿名同样覆盖 LLM 票）；rater 可见的接口返回体不含 llm 字样。
4. **LLM 故障不死锁**：job 永久失败 → retry 救回；救不回 → fallback 降级双人正常派单；llm_panel 两票皆失败 → 降级；fallback 幂等、不碰已有票的 pair。
5. **凭证与输出鲁棒**：api_key 加密/脱敏/错误消息不泄露（同 M6 标准）；垃圾输出/markdown fence/越界 grade/缺 reason → 不产生脏票，job failed 可读。

---

### Task 1: 迁移 0008 + provider 核心

**Files:**
- Modify: `packages/worker/src/db/schema.ts`（llm_configs、llm_calibration_runs、llm_calibration_items）、`packages/worker/src/db/schema-judging.ts`（llm_jobs；judgments.source TS 枚举加 'llm' + `llmConfigId` 列；pairs 加 `humanVotesRequired` integer notnull default 2）
- Create: `packages/worker/drizzle/0008_*.sql`、`packages/worker/src/llm/provider.ts`、`packages/worker/src/llm/prompt.ts`
- Test: `packages/worker/test/llm-provider.test.ts`、`packages/worker/test/schema-judging.test.ts`（追加）

**Interfaces:**
- Produces:
  - 四表 DDL（字段见 Global Constraints；llm_jobs 唯一 `(round_id, pair_id, llm_config_id)`；items 唯一 `(run_id, golden_task_id)`）；judgments.llm_config_id（nullable FK→llm_configs）；pairs.human_votes_required（default 2——存量行自然等价）
  - `class LlmError extends Error { code: 'http_error'|'invalid_response'|'timeout'|'not_configured'; httpStatus?: number }`
  - `renderPrompt(template: string, vars: Record<string, string>): string`
  - `gradingDescription(levels: number): string`（4 档 → `0=无关, 1=边缘相关, 2=相关, 3=完全相关`；2/3/5 档合理梯度）
  - `DEFAULT_PROMPT_TEMPLATE: string`
  - `parseAnnotateResponse(content: string, maxGrade: number): { grade: number; reason: string }`
  - `interface AnnotateContext { query: string; product: { title: string; category: string | null; price: string | null; attrs: unknown }; levels: number }`
  - `annotateWithOpenAI(cfg: { endpoint: string; model: string; apiKey: string | null }, prompt: string, maxGrade: number, fetchImpl?: typeof fetch): Promise<{ grade: number; reason: string }>`
  - `annotateWithWorkersAI(ai: Ai | undefined, model: string, prompt: string, maxGrade: number): Promise<{ grade: number; reason: string }>`

- [ ] **Step 1: 写失败测试**：renderPrompt（全变量/未知变量原样/多处替换）；gradingDescription（2/3/4/5 档）；parseAnnotateResponse（纯 JSON、```json fence、前后散文、grade 越界 -1/99/3.5/"2"、缺 grade、缺 reason 默认 ""、纯垃圾 → 解析或抛 invalid_response）；annotateWithOpenAI（stub fetch：URL 拼接、Bearer 头、无 key 无头、502→http_error 不含 key、body 读取期 abort→timeout、choices 异常→invalid_response）；annotateWithWorkersAI（undefined→not_configured；stub ai.run 成功解析）；schema（四表读写、两个唯一约束、judgments.llm_config_id、pairs.human_votes_required 默认 2）
- [ ] **Step 2:** 跑测试确认失败
- [ ] **Step 3:** 实现 + drizzle-kit generate 0008（人工核对产出——judgments/pairs 是既有表，ALTER 增量须保留数据）+ 应用迁移
- [ ] **Step 4:** 测试通过（446 基线不回退）
- [ ] **Step 5: 提交** — `feat: add llm schema and provider abstraction`

---

### Task 2: LLM 配置 CRUD + test 端点

**Files:**
- Create: `packages/worker/src/routes/llm-configs.ts`
- Modify: `packages/worker/src/index.ts`（挂载 `/api/projects/:id/llm-configs`）
- Test: `packages/worker/test/llm-configs.test.ts`

**Interfaces:**
- Consumes: Task 1 provider + M6 加密基建
- Produces:
  - `GET /api/projects/:id/llm-configs` → `{ configs: [...] }`（登录可读；api_key 恒 `"••••"`|""）
  - `POST /api/projects/:id/llm-configs`（PM/admin；zod：name 必填、provider 枚举、openai_compatible 时 endpoint 必填、model 必填、prompt_template 缺省 DEFAULT）
  - `PATCH /api/projects/:id/llm-configs/:cid`（api_key 留空=保留；模板变更 → prompt_version+1）
  - `DELETE /api/projects/:id/llm-configs/:cid`（judgments FK 引用或未 done 轮次 config 引用 → 409 `config_in_use`）
  - `POST /api/projects/:id/llm-configs/:cid/test`（见 Global Constraints）
  - 跨租户 404；rater 写 403

- [ ] **Step 1: 写失败测试**：新建（默认模板 version=1、api_key `enc:v1:` 落库、响应脱敏）；PATCH 改模板 → version 2、不改保持；api_key 留空保留/提供重加密；无 CREDENTIAL_KEY 写 key → 503；DELETE 被引用 409（造一条 llm judgment + 一个引用该 config 的 draft 轮次）；test 端点成功/错误透传；跨租户 404；rater 403
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: add llm config crud and test endpoint`

---

### Task 3: 两票汇合重构（human 模式行为等价）

**Files:**
- Create: `packages/worker/src/judging/votes.ts`
- Modify: `packages/worker/src/judging/finalize.ts`（source 参数扩 `'human'|'arbitration'|'human_llm'|'llm'`）、`packages/worker/src/routes/judgments.ts`（submit 走 resolvePairVotes）、`packages/worker/src/routes/tasks.ts`（MAX_ASSIGNMENTS_PER_PAIR → pairs.human_votes_required 两处）、`packages/worker/src/routes/arbitration.ts`（选票过滤 human → human+llm）
- Test: `packages/worker/test/votes.test.ts`（新）、`packages/worker/test/rounds.test.ts`/`tasks.test.ts` 既有全绿为等价证据

**Interfaces:**
- Consumes: Task 1 schema（human_votes_required、judgments.llm_config_id）
- Produces:
  - `resolvePairVotes(db, pairId): Promise<'waiting'|'agreed'|'to_arbitration'>`（语义见 Global Constraints；来源推导：2人='human'、1人+1机='human_llm'、2机='llm'）
  - submit 响应契约不变：`recorded | agreed | to_arbitration`
  - 派单上限读 pairs.human_votes_required（默认 2 → human 模式等价）

- [ ] **Step 1: 写失败测试**（votes.test.ts 单测共享函数）：pending + 1 票 → waiting 且置 rating；2 人同分 → agreed + gold label source='human'；2 人分歧 → to_arbitration；已 arbitration/finalized 的 pair 再调 → 不动作；来源推导三案（2人/1人1机/2机——后两案手工插 llm 票）
- [ ] **Step 2:** 确认新测试失败
- [ ] **Step 3:** 实现 votes.ts + finalize.ts 扩展 + judgments.ts 改造 + tasks.ts 两处 + arbitration.ts 选票扩展
- [ ] **Step 4:** 新测试通过 + **既有 446 全绿（等价性主证据）**
- [ ] **Step 5: 提交** — `refactor: unify two-vote resolution across human and llm votes`

---

### Task 4: 轮次判定模式 + 入队钩子

**Files:**
- Modify: `packages/worker/src/routes/rounds.ts`（创建校验 + import-results 钩子）、`packages/worker/src/judging/persist-pairs.ts`（persistQueryResults 按模式落 human_votes_required）、`packages/worker/src/judging/fetch-consumer.ts`（finalizeRoundIfComplete 钩子）、`packages/worker/src/routes/invalidations.ts`（rejudge 钩子）
- Create: `packages/worker/src/llm/enqueue.ts`
- Test: `packages/worker/test/llm-enqueue.test.ts`

**Interfaces:**
- Consumes: Task 1/3
- Produces:
  - round 创建 body 扩展 `judging?: { mode, llm_config_ids }`（缺省 human；校验见 Global Constraints）
  - `enqueueLlmJobs(db, env, roundId, pairIds?): Promise<number>`（语义见 Global Constraints）
  - persistQueryResults 新参数 `humanVotesRequired: number`（调用方按模式传 1/2）

- [ ] **Step 1: 写失败测试**：human_llm 建轮次导入 → pending pair hvr=1 且每 pair 1 个 job（快照 prompt_version）；llm_panel → hvr=2 且每 pair 2 个 job（两 config）；human（缺省）→ hvr=2 零 job；reused/invalidated pair 无 job；config 不属于项目/被禁用/数量不对 → 400 invalid_llm_config；rejudge 后该 pair 获得 job；绑定缺失 → 返回 0 不报错；轮次创建响应/详情回读 judging 配置
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: add round judging modes and llm job enqueue`

---

### Task 5: LLM 消费者 + 队列接线

**Files:**
- Create: `packages/worker/src/llm/annotate-consumer.ts`
- Modify: `packages/worker/src/index.ts`（queue handler 按 batch.queue 分发）、`packages/worker/src/env.ts`（LLM_ANNOTATE?、AI?）、`packages/worker/wrangler.toml`（llm-annotate producer/consumer + [ai]）
- Test: `packages/worker/test/llm-annotate.test.ts`

**Interfaces:**
- Consumes: Task 1 provider、Task 3 resolvePairVotes、Task 4 enqueue
- Produces:
  - `type LlmMessageBody = { kind: 'pair'; round_id; pair_id; llm_config_id; job_id } | { kind: 'golden'; run_id; golden_task_id }`（golden 分支 Task 8 实现——本任务 default 分支 ack 跳过）
  - `export const queue: { queue(batch: MessageBatch<LlmMessageBody>): Promise<void> }`（pair 分支完整语义见 Global Constraints）

- [ ] **Step 1: 写失败测试**（miniflare 真队列 + waitFor）：human_llm 轮次导入后 → pending pair 获得 llm 票（stub fetch）；**端到端汇合**：llm 票先到 + 人类提交同分 → 定稿 gold source='human_llm'；人类先提交（llm 票未到）→ recorded/waiting → llm 票到 → 定稿；llm_panel → 两票到齐自动定稿（gold source='llm'）、两票分歧 → pair 进 arbitration 且仲裁选票含 2 条 llm 票（匿名）；人票 LLM 票分歧 → arbitration（仲裁选票 1 人 1 机）；幂等重投 → 恰一条 llm 票；业务错误 stub 500 → job failed attempts=1 且 ack；config 禁用后消费 → failed `llm_config_unavailable`；**search-fetch 既有测试全绿（队列分发回归）**
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: add llm annotation consumer with vote resolution`

---

### Task 6: 覆盖率五桶

**Files:**
- Modify: `packages/worker/src/judging/metrics.ts`（resolveRoundGrades 票解析与 source 推导）、`packages/worker/src/routes/metrics.ts`（coverage 桶）
- Test: `packages/worker/test/metrics.test.ts`（追加/调整）

**Interfaces:**
- Consumes: Task 3 来源语义
- Produces:
  - `PairGrade.source: 'human_agreed'|'arbitration'|'reused'|'human_llm'|'llm'`
  - coverage: `{ reused, human_agreed, human_llm, llm, arbitration, resample_overturns }`

- [ ] **Step 1: 写失败测试**：五桶各造 1 pair（reused 复用、2人一致、1人+机一致、2机一致、仲裁）→ coverage 计数正确；定稿 grade 解析不受票来源影响（1人=3+机=3 → grade 3）；纯 human 轮次既有断言不回退
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: split coverage by vote composition`

---

### Task 7: annotate/retry + annotate/fallback + progress.llm

**Files:**
- Modify: `packages/worker/src/routes/rounds.ts`
- Test: `packages/worker/test/llm-annotate.test.ts`（追加）

**Interfaces:**
- Consumes: Task 4/5
- Produces:
  - `POST /api/rounds/:id/annotate/retry` → `{ retried }`（failed + 超龄 pending；503 在重置前）
  - `POST /api/rounds/:id/annotate/fallback` → `{ demoted }`（语义见 Global Constraints）
  - progress 扩展 `llm: { total, pending, success, failed } | null`

- [ ] **Step 1: 写失败测试**：failed job retry 重投成功（rating 中也可）；超龄 pending 救回、新鲜 pending 不动；retried=0 不报错；**fallback**：human_llm 轮次造 2 个永久失败 pair → fallback → demoted=2、hvr=2、job 清空、随后正常派双人单（tasks/next 取到该 pair 两次）；已有 1 票的 pair 不被降级；llm_panel 两 job 皆败 → 降级；fallback 幂等（二次调用 demoted=0）；rater 403；跨租户 404；progress.llm 计数与 null
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: add llm vote retry and human fallback`

---

### Task 8: 黄金题校准（按模型）

**Files:**
- Create: `packages/worker/src/routes/llm-calibrations.ts`
- Modify: `packages/worker/src/llm/annotate-consumer.ts`（golden 分支）、`packages/worker/src/index.ts`（挂载 `/api/projects/:id/llm-configs/:cid/calibrations` 与 `/api/projects/:id/llm-calibrations`）
- Test: `packages/worker/test/llm-calibrations.test.ts`

**Interfaces:**
- Consumes: Task 1/2/5
- Produces:
  - `POST /api/projects/:id/llm-configs/:cid/calibrations` → `{ run_id, total }`（409 llm_disabled / 409 calibration_running（按 config）/ 400 no_golden_tasks）
  - `GET /api/projects/:id/llm-calibrations` → `{ runs: [{ id, llm_config_id, config_name, model, status, prompt_version, total, done, correct, accuracy, created_at }] }`
  - `GET /api/projects/:id/llm-calibrations/:rid` → run + items 明细（query 文本、商品标题、expected/llm_grade、correct、reason、status、error）
  - 消费者 golden 分支（语义见 Global Constraints；item 非 pending → ack；run 全部 item 非 pending → done）

- [ ] **Step 1: 写失败测试**：完整流——2 个 config 各 3 题（一模型全对、一模型错 1）→ 两 run done、accuracy 分别 1.0 与 2/3、列表可按 config 对比；错题明细含 query 文本与 llm reason；同 config 并发 run → 409（不同 config 可并行）；config 禁用 → 409；无黄金题 → 400；某题 LLM 500 → 该 item failed、run 仍 done；重投不双写；缺快照 → failed `snapshot_not_found`；跨租户 404
- [ ] **Step 2-4:** 失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `feat: add per-model golden calibration`

---

### Task 9: 前端——LLM 配置管理 + 轮次模式 + 进度/降级 + 校准对比 + 覆盖率

**Files:**
- Create: `packages/web/src/pages/LlmConfigsPage.vue`
- Modify: `packages/web/src/router/index.ts`（`/projects/:id/llm-configs`）、`packages/web/src/pages/ProjectDetailPage.vue`（入口）、`packages/web/src/components/RoundCreateWizard.vue`（判定模式步）、`packages/web/src/pages/RoundDetailPage.vue`（llm 进度 + 重试 + 降级按钮）、覆盖率展示（五桶）、`packages/web/src/locales/zh-CN.ts`
- Test: 无单测要求；验证 = `pnpm -r test` 绿 + `pnpm --filter web build` 绿

**Interfaces:**
- Consumes: Task 2/6/7/8 全部端点
- Produces:
  - **LlmConfigsPage**（PM/admin）：配置列表（名称/provider/model/enabled/prompt_version + 编辑/测试/校准/删除）+ 新建/编辑对话框（provider 单选、endpoint/model/api_key 留空=不变、模板编辑区显 version 与"修改自动升级版本"提示）+ 测试对话框（query+商品 → grade/reason 或错误）+ 校准区（按 config 触发 + runs 列表——config 名称/模型/准确率/状态并排对比 + 明细弹窗错题高亮 expected vs llm_grade）
  - **RoundCreateWizard**：数据源步之后加"判定模式"步——radio 三模式（human 默认）；human_llm → 单 config 下拉；llm_panel → 两个 config 下拉（互斥校验）；所选 config 无通过校准记录时显示警告（不硬拦）
  - **RoundDetailPage**：llm 进度块（复用 fetch 进度样式；failed>0 时 PM/admin 显"重试失败"与"降级为双人"按钮）
  - **覆盖率**：五桶展示（复用/双评一致/人机一致/双机一致/仲裁 + 重评翻案）
  - 文案全走语言包（`page.llmConfigs.*`、`page.projectDetail.roundWizard.judging.*`、`page.roundDetail.llm.*` 等）

- [ ] **Step 1:** LlmConfigsPage（列表 + CRUD 对话框 + 测试 + 校准三区）
- [ ] **Step 2:** 向导判定模式步 + 轮次详情 llm 进度/降级 + 覆盖率五桶 + 路由/入口/语言包
- [ ] **Step 3:** `pnpm -r test` 绿 + `pnpm --filter web build` 绿
- [ ] **Step 4: 提交** — `feat: add llm judge management and judging mode ui`

---

### Task 10: 端到端走查 + 文档

**Files:**
- Modify: `README.md`（M7 节）、`docs/backlog.md`
- Test: 无——走查证据存 `.superpowers/sdd/2026-11-27-m7-llm-preannotation/walkthrough/`（gitignored）

**走查场景（worktree 内 wrangler dev，端口 8788 起递增；本地 D1 重置重放迁移；CREDENTIAL_KEY 配好）：**
1. stub OpenAI 服务挂**两个模型**（smart：按 query 规则给分；basic：恒给 1 分）→ 建 2 个 config → test 端点各验证 → api_key `enc:v1:` 落库 + 响应脱敏抽查
2. 校准对比：5 题黄金题库 → 两 config 各跑校准 → smart 准确率高于 basic、错题明细可见
3. human_llm 轮次（smart）：导入 8 query → llm 票到齐 → 人类判分（1 pair 刻意一致、1 pair 刻意分歧）→ 一致定稿 gold source='human_llm'、分歧进仲裁（仲裁页两票匿名）→ 仲裁定稿 → 覆盖率五桶正确
4. llm_panel 轮次（smart+basic）：导入 → 一致 pair 自动定稿（source='llm'）、分歧 pair 进仲裁 → 仲裁时能看到哪模型被推翻（数据层）
5. 故障演练：smart 对特定 query 回 500 → job 3 次后永久 failed → retry 仍败 → fallback 降级 → 该 pair 正常派双人 → 轮次完成
6. 双盲抽查：rater 任务/提交响应体无 llm 字段；仲裁选票匿名
7. README M7 节：判定模式说明与人力成本账（human_llm 省 50%、llm_panel 一致零人力）、配置指南（endpoint=base URL 拼 /chat/completions、workers_ai、模型名示例）、prompt 变量表与版本留痕、队列拓扑、retry/fallback 语义、校准选型工作流、已知限制（rejudge 之外存量 pending 不补票、校准无单题重试、Workers AI 本地 dev 限制、LLM 票暂无 Kappa）

- [ ] **Step 1-4:** 走查脚本 + 证据落 walkthrough/ → README/backlog 更新 → 提交 — `docs: add m7 walkthrough evidence and readme`
