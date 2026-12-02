# LLM 级联评审模式（llm_cascade）与质量保障网设计

日期：2026-12-02
状态：已定稿（builder check 完成，5 个问题已闭环）

## 1. 意图与背景

系统的核心不变量是**两票制**：每个 (query, product) pair 需 2 票定稿，票数来源由轮次评审模式决定（`human` 双人 / `human_llm` 人机各一 / `llm_panel` 双 AI）。`llm_panel` 在双 AI 一致时零人工，但每个 pair 固定消耗 2 次 LLM 调用，且分歧全部涌入人工仲裁。

用户（平台的使用者，自带 API key）需要更省 token 的标注能力。本设计把"级联标注"做成第四种评审模式：便宜的主力模型全量初评，强的兜底模型只在必要时复评，配合一套可验证的质量保障网，让用户在**看得见质量证据**的前提下把 token 消耗降下来。

置信度触发的可行性论证（2026-12 调研结论）：LLM 自报置信度的校准是**任务 × 模型代际 × 引出方式**三依赖的——复杂推理任务上失准的证据不能外推到商品相关性这种简单 4 档分类任务；2025 后旗舰模型的 verbalized confidence 逐代改善（arXiv 2609.10996 的"兼容性转变"）；正确的引出方式（先理由后置信）显著改善校准（arXiv 2511.14275）。残余风险（过度自信、分布塌陷、逐次不稳）的共性解法是**按配置实测**而非信仰。因此本设计不把置信度当作先验可信的信号，而是把置信度校准度做成黄金题校准的内建输出，**实测达标的配置才解锁置信度触发**——模型迭代带来的改善会自动反映在校准报告里并解锁更省的路由策略。

与主设计文档（`docs/2026-11-25-search-relevance-evaluation-design.md`）§4.4 的关系：信任阶梯 `human → human_llm → llm_panel` 新增一档 `llm_cascade`，阶梯的把关哲学不变——AI 自主权扩大必须以黄金题校准与仲裁推翻数据为前提。§13 决策 #3 需要补记。

## 2. 目标 / 非目标 / 反目标

**目标**
- 新模式 `llm_cascade`：建轮时用户选定**主力配置**（便宜）与**兜底配置**（强），均为项目现有 `llm_configs`；产品文案说明选型建议；
- 路由三触发器（任一命中即调兜底模型复评）：① 置信度低于阈值（门禁控制）；② 高风险切片（新类目/项目标记类目）；③ 随机审计流（默认 10%，确定性抽样）；
- 未触发 pair 单票定稿；触发后两票一致定稿、分歧走**现有人工盲仲裁**（不设第三 AI 裁判）；
- 质量网四件套：校准升级（weighted κ、分档准确率、置信度校准 ECE + 门禁结论）、cascade 轮次 done 后自动分层抽检、LLM 推翻率熔断、路由报表；
- QC 端点补上 LLM 投票的 κ/一致率（吸收 backlog 既有条目）。

**非目标**
- logprobs 置信度信号源（v2；v1 用 verbalized confidence，理由见 §4）；
- 基于历史推翻率的切片触发器（v2，需先积累路由数据）；
- 同配置高温自一致触发（v2 备选信号）；
- `human` / `human_llm` / `llm_panel` 三种现有模式的行为变更（逐字节不变）；
- 人类投票的 κ 逻辑改动（已存在）；metrics 加权公式改动；
- 自动周期抽检调度（cascade 轮次 done 时自动触发一次即可，不做 cron）。

**反目标（做了就算失败）**
- 无校准数据或校准不达标的配置启用置信度触发——唯一硬门禁，必须自动禁用并说明；
- 审计流不可复现（必须确定性 hash 抽样，禁止运行时随机）；
- 单票 gold 与双票 gold 无法区分回溯（路由决策必须逐 pair 落库）；
- 置信度解析失败时静默放行——契约违规一律 `invalid_response`，不产生脏票。

## 3. 约束

- D1 单语句绑定变量上限 100：插入沿用现有分块模式（`enqueue.ts` INSERT_CHUNK_SIZE=9、queue sendBatch ≤100）；
- 规模假设：≤40k pairs/轮；路由判定发生在 consumer 内，每 pair 增加 1 次 routing 行写入 + 1 次最新校准门禁读取（索引查询），可接受；
- **compute-on-read 哲学的唯一例外**：校准的 κ/ECE/门禁结论在校准 run 完成时计算并落库（`llm_calibration_runs` 新列）。理由：路由判定是写路径上的高频操作，不能每次现算全量校准项；且门禁结论是"判定输入"而非"报表"。QC/绩效报表维持现算不变；
- 双盲契约：judging/routing 配置、路由报表仅管理角色可见（沿用 `canSeeLlmRoundMetadata` 的既有条件），评分员视图不出现；
- prompt 模板 per-config 快照：存量配置的模板无 confidence 字段，解析时 confidence 缺失 → null，该配置的置信度触发器自动不可用（切片+审计触发仍可用），不强制用户改模板；
- 置信度引出方式：输出契约键序固定为 `{"grade", "reason", "confidence"}`——理由在置信度之前（先理由后置信，§1 调研结论）。

## 4. 方案取舍（Approaches）

| 方案 | 内容 | 结论 |
|---|---|---|
| A `llm_single` 单票模式 | 1 个 AI 一票定稿，质量全靠校准门禁 + 抽检 | 否决：一刀切单票丢失"分歧即不确定性路由"能力；调研显示按风险定向送审比随机抽检多发现 2–3 倍问题 |
| **B `llm_cascade` 级联（选定）** | 主力全量初评，兜底按触发器复评，分歧人工仲裁 | **选定**：省 token（触发率越低越省，理论上界 50%）与质量信号（疑难 pair 保留分歧检测+人工仲裁入口）兼得；与用户"配置由用户决定、产品说明清楚"的诉求一致 |
| C 自一致级联 | 第二票用同配置高温复评 | 否决（留 v2 备选）：只降逐次噪声，不纠系统偏见；两个不同模型家族的分歧才有纠偏价值，与 `llm_panel` 要求两不同配置的哲学一致 |

**置信度信号源取舍**：v1 用 verbalized confidence 而非 logprobs。理由：① 两个 provider（openai_compatible / workers_ai）统一可用，logprobs 在 workers_ai 与各兼容端点上支持不一；② 2026 年证据显示 post-2025 旗舰模型上 verbalized 已反超 logprob 软评分（arXiv 2609.10996）；③ 实现只在现有输出契约上加一个可选字段。logprobs 作为 v2 增强信号源保留。

**置信度可信度的争论与解法**（记录决策依据）：调研中"置信度校准差"的证据主要来自复杂任务；简单分类 + 正确引出 + 新代际模型下可用，且随模型迭代改善。但过度自信/分布塌陷/逐次不稳三个风险真实存在，故设计为**每配置实测门禁**（§6.4），而非全局信任或全局禁用。

## 5. 数据模型

### 5.1 轮次 judging 配置扩展（`eval_rounds.config` JSON）

```json
{
  "judging": {
    "mode": "llm_cascade",
    "llm_config_ids": ["<primary_config_id>", "<secondary_config_id>"],
    "routing": {
      "confidence_threshold": 0.8,
      "audit_ratio": 0.1,
      "confidence_trigger": true,
      "new_category_ratio": 1.0,
      "slice_categories": ["3C数码"]
    }
  }
}
```

- `llm_config_ids` **有序**：[0]=主力，[1]=兜底；校验恰好 2 个不同 id、均属本项目且 enabled（沿用 `isValidJudging` 模式）；
- `routing` 整体可缺省，缺省值如上；`confidence_threshold ∈ (0,1]`，`audit_ratio ∈ [0,1]`，`new_category_ratio ∈ [0,1]`（新类目 pair 的升级比例，1.0=全量升级，用户按 token 预算自行调节）；
- `RoundJudging` 类型与 `parseRoundJudging` 相应扩展；老轮次无 `routing` 键读出默认值；非 cascade 模式忽略该键；
- `human_votes_required` 映射：cascade → 0（同 `llm_panel`）。

### 5.2 `judgments` 加列

| 列 | 类型 | 说明 |
|---|---|---|
| confidence | real null | 仅 source='llm' 票可能携带；模型未输出则为 null |

### 5.3 新表 `llm_cascade_routings`

每 pair 至多一行，记录路由决策（反目标：单双票必须可区分回溯）。

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | uuid（代理主键，代码库每表一 id 的惯例；pair_id 另有唯一索引保证每 pair 至多一行） |
| pair_id | text FK→pairs | 幂等键（onConflictDoNothing 语义），唯一索引 |
| round_id | text FK→eval_rounds | |
| decision | text enum | `'finalize_single'` \| `'escalate'` |
| triggers | text JSON null | 命中的触发器数组，如 `["confidence","audit"]`；finalize_single 时为 `[]`（写入方恒写数组，NULL 仅为防御性容忍） |
| primary_confidence | real null | 主票置信度快照（无则 null） |
| secondary_job_id | text null | 逻辑引用 llm_jobs，**不设 FK**：`annotate/fallback` 会删除 llm_jobs 行，FK 会让这条逃逸舱在被降级的 cascade pair 上 500；沿用 audit_logs 的无 FK 先例（`schema.ts` audit 表注释） |
| note | text null | 如 `secondary_unavailable`（兜底配置被禁用/删除时的降级留痕） |
| created_at | timestamp | |

索引：`(round_id, decision)`（路由报表聚合用）。

### 5.4 校准表加列

`llm_calibration_items`：

| 列 | 类型 | 说明 |
|---|---|---|
| confidence | real null | 校准消费时模型输出的置信度 |

`llm_calibration_runs`（完成时计算落库，§3 的例外）：

| 列 | 类型 | 说明 |
|---|---|---|
| kappa | real null | weighted Cohen's κ（线性权重，vs expected_grade） |
| ece | real null | 置信度期望校准误差（§6.4） |
| confidence_gate | integer null | 1=置信度触发可用，0=不可用；无置信度数据时 null |

### 5.5 项目 qc_config 扩展

`projects.qc_config` JSON 增可选键（`parseQcConfig` 扩展，缺省用默认）：

```json
{
  "llmBreaker": { "windowSize": 50, "maxOverturnRate": 0.3, "action": "alert" }
}
```

`action`：`alert`（写 audit_log + QC 页展示）| `suspend`（置 `llm_configs.enabled=0`，后续 enqueue 自动跳过——复用现有 disabled 语义）。

## 6. 核心流程

### 6.1 入队（`enqueue.ts`）

cascade 模式的 `enqueueLlmJobs` 只为**主力配置**创建 job（兜底 job 由路由 hook 按需创建）。三个既有 hook（import-results / fetch finalize / invalidation rejudge）不变。

### 6.2 消费与路由（`annotate-consumer.ts`）

主票 job 消费流程：渲染 prompt（模板含 confidence 契约）→ 调 provider → 解析（§6.3）→ 条件插入 vote（现有幂等 SQL，增 confidence 列）→ **路由判定** → 写 `llm_cascade_routings` 行（pair_id 幂等）→ escalate 时创建兜底 job + 队列消息（行先于消息，沿用现有顺序保证）→ `resolvePairVotes`。

兜底票消费走同一 consumer：vote 落地后无路由步骤（routing 行已存在），直接 `resolvePairVotes` 走两票逻辑。

**崩溃恢复契约**（定稿，消除"success 已标但兜底 job 未建"的死锁窗口）：主票 job 的 `markJob(success)` 在路由行写入与兜底 job 创建**之后**执行。路由判定读取的是 `judgments` 中实际落库的那张主票（而非本次 LLM 调用的返回值），保证重投时决策确定；routing 行（pair_id 幂等）与兜底 job（`llm_jobs` (round, pair, config) 唯一键去重，复用 enqueue 的 existing-jobs 检查）均可安全重放。由此：success 之前崩溃 → 重投重跑 annotatePair（可能多调一次 LLM，但条件 vote 插入幂等、旧票保留、路由按库存票重算、全部写操作幂等）；success 之后崩溃 → 现有 success-重投路径只重跑 `resolvePairVotes` 即可收敛，不死锁、不重复建 job。

**路由判定**（仅当轮次为 cascade 且 job 的 config 是主力时执行；三个触发器任一命中即 escalate）：

1. **置信度触发**：`routing.confidence_trigger` 开启 且 主票 confidence 非 null 且 < `confidence_threshold` 且 **主力配置的当前 model 与 prompt_version 均有校准覆盖**——即存在 `run.model = config.model AND run.prompt_version = config.prompt_version` 的最新 done run 且其 `confidence_gate = 1`（单次索引查询）。无匹配 run（从未校准，或换模型/改模板后校准已过期）→ 视为无校准数据，触发器禁用并在 UI 显示"校准缺失/已过期"。这是反目标"无校准数据启用置信度触发"的硬门禁，model 热切换（`PATCH /llm-configs/:cid` 不 bump prompt_version）不能继承旧模型的门禁结论；
2. **切片触发**：pair 的商品类目命中 `slice_categories`（用户显式标记的重点类目，命中即 100% 升级）；或类目为**新类目**——本轮之前该项目历史 finalized pairs 中从未出现该类目——且命中 `new_category_ratio` 比例抽样：`SHA-256(pair_id | round_id | "newcat")` 映射 [0,1) < ratio（与审计流不同盐、互不占额；确定性可复现，ratio=0 关闭、=1 全量）。新类目判定按项目查 distinct 类目，一次查询 + consumer 内缓存；
3. **审计触发**：`SHA-256(pair_id | round_id)` 映射到 [0,1) 均匀值 < `audit_ratio`——确定性、可复现、与 pair 内容无关（无偏）。

**降级**：escalate 时兜底配置已禁用/删除 → 写 routing 行 `decision='finalize_single'` + `note='secondary_unavailable'`，不阻塞轮次（与 enqueue 的 best-effort 哲学一致）；路由报表单独计数暴露。

### 6.3 输出契约扩展（`prompt.ts` / `provider.ts`）

- `DEFAULT_PROMPT_TEMPLATE` 末行改为：`请只输出一个 JSON 对象，不要输出任何其他内容：{"grade": <0 到 {{max_grade}} 之间的整数>, "reason": "<一句话理由>", "confidence": <0 到 1 之间的小数，表示你对该评分的把握>}`；
- `parseAnnotateResponse`：confidence 缺失 → null；存在则必须是 [0,1] 的 JSON number，否则 `invalid_response`（严格契约，不产生脏票）；
- 存量配置的自定义模板无 confidence 字段 → 正常解析，confidence=null。

### 6.4 票解决与定稿（`votes.ts`）

`resolvePairVotes` 扩展 cascade 感知（加载 pair 所属轮次的 judging + routing 行，两次索引查询）：

- 1 票 且 routing.decision='finalize_single' → `finalizePair(db, pairId, grade, 'llm')`（gold source 仍为 `'llm'`，单双票区分由 routing 行承担，不污染 source 枚举）；
- 2 票 → 现有逻辑逐字节不变（一致定稿 / 分歧仲裁）；
- 1 票且无 routing 行（兜底票尚未落地或主票刚写入）→ waiting。

放在 `resolvePairVotes` 内部（而非 consumer 直接调 finalize）的理由：队列重投、job retry 等所有恢复路径都汇聚到这一个函数，单票定稿语义因此天然幂等可恢复。

### 6.5 校准升级（`llm-calibrations.ts` + consumer 校准分支）

- 校准 item 消费时解析并存储 confidence（§5.4）；
- run 完成（全部 item 终态）时计算并落库：
  - **weighted κ**：`kappa.ts` 新增 `weightedCohensKappa(pairs, weights)`，线性权重 `w(|a-b|) = 1 - |a-b|/maxGrade`（有序 4 档，相邻档分歧不应与跨档同罚）；样本 <5 或 pe=1 → null（沿用现有约定）；
  - **分档准确率**：每 expected_grade 的准确率（报表展示，不落库）；
  - **ECE**：按 confidence 分 10 桶，`Σ (|bucket|/n) × |bucket准确率 − bucket均值置信度|`；confidence 覆盖率 <50% 的 run 不计算（ece=null）；
  - **confidence_gate**：ece 非 null 且 ≤ 0.15 → 1；ece > 0.15 → 0；ece null → null。阈值 0.15 为初始默认值，随真实数据校准（builder 可在实现时按分布调整并记录理由）；
- 校准详情端点返回新增字段；κ 不达 `qc_config.kappaThreshold` 时 UI 警告（软门禁，沿用"未校准模型提醒"哲学），confidence_gate=0 时明示"置信度触发已自动禁用"。

### 6.6 LLM 推翻率熔断（`breaker.ts` 扩展）

- 口径复用绩效报表的 `overturned_rate`（仲裁推翻某 config 票数的比率，`performance.ts:453-495`）；
- 触发点：仲裁提交使某 llm 票被推翻时，检查该 config 最近 `windowSize` 次被仲裁的推翻率 ≥ `maxOverturnRate` → 按 `llmBreaker.action` 执行 alert（audit_log + QC 页横幅）或 suspend（enabled=0）；
- 默认 action='alert'（与人类熔断器哲学一致：默认只告警）。

### 6.7 自动分层抽检（`resample.ts` 扩展）

- cascade 轮次 `syncRoundStatus` 翻 done 时自动执行一次现有 resample 流程（非 cascade 轮次维持手动触发不变）。**每轮至多自动触发一次**：以"该轮已存在 resample 来源的 assignment"为守卫——抽检推翻导致 done → arbitrating → done 的再次翻转不再自动触发新一轮（否则推翻会制造无界的人工工作波次）；
- 分层权重：单票定稿 pair 的入样权重为双票 pair 的 2 倍（v1 简单二档加权；`llm_cascade_routings` 提供区分依据）；审计流 pair 已是双票，自然落入低权档；
- 推翻回流仲裁、金标版本递增等现有语义不变。

### 6.8 QC 端点（`qc.ts`）

放开 `source='human'` 过滤：轮次内两票均为 llm 时计算 LLM-LLM agreementRate/κ（复用 `cohensKappa`，人类部分逻辑不变）；cascade 轮次额外返回单票/双票 pair 计数。

## 7. API

| 端点 | 变更 | 说明 |
|---|---|---|
| `POST /projects/:id/rounds` | 扩展 | judgingSchema 增 `'llm_cascade'` + 可选 `routing` 对象（zod 范围校验）；语义校验沿用 `isValidJudging`（恰好 2 个不同 enabled config）。κ 不达标**不硬拒**（软门禁哲学），响应不变 |
| `GET /rounds/:id/routing-report` | 新增 | 管理角色。返回：各 decision/trigger 计数、第二票一致率、审计流分歧率（=单票 pair 错误率的无偏估计）、`secondary_unavailable` 计数、token 节省估算（单票定稿数 / 总 pair 数） |
| `GET /rounds/:id/qc` | 扩展 | §6.8 |
| `GET /projects/:id/llm-calibrations*` | 扩展 | run 序列化增 `kappa`、`ece`、`confidence_gate`、分档准确率 |
| `POST /rounds/:id/resample` | 不变 | 手动触发保留；cascade 自动触发复用同一内部函数 |

审计：模式创建/熔断动作入 audit_log（沿用现有）。

## 8. UI（web 包）

- **建轮向导**：模式选择增「AI 级联（省 token）」；选中后展示两个配置选择器（标注"主力模型（便宜、全量）"/"兜底模型（强、按需）"）+ 路由旋钮（置信度阈值 0.8、审计比例 10%、新类目升级比例 100%、重点类目多选，均带默认值与说明文案）；选型建议文案："主力选便宜模型承担全量初评，兜底选强模型只复评疑难样本；两模型建议来自不同厂商以互相纠偏"；
- **校准报告页/配置页**：κ、分档准确率、ECE、置信度门禁状态（含禁用原因）；κ 低于阈值警告；
- **轮次详情（管理视图）**：路由报表卡片（触发率、各触发器占比、审计流分歧率、token 节省）；
- **README**：模式表加第四行（票数构成、人工成本、适用场景）；主设计文档 §4.4 信任阶梯与 §13 决策 #3 补记 cascade。

## 9. 二期设计（本设计不实现，仅记录方向）

- **logprobs 信号源**：openai_compatible 端点请求加 `logprobs`，取 grade token 概率作为置信度，与 verbalized 并存可配；
- **历史推翻率切片**：基于一期积累的路由/仲裁数据，把"历史高推翻 query 类型"做成自动切片触发器；
- **自一致触发**：同配置高温复评作为置信度缺失时的降级触发器；
- **轮内类目毕业**：新类目在本轮积累 ≥N 个双票定稿后视为"已校准"、停止按比例升级，进一步压缩新类目占比高的大轮次的兜底 token 消耗（依赖一期路由/仲裁数据积累）；
- **ECE 阈值自适应**：按项目历史校准分布自动调整 0.15 默认值。

## 10. 留给 builder 的决定

- 审计 hash 的具体实现（SHA-256 截断映射 [0,1)，20 行内）；
- ECE 桶数（默认 10）与覆盖率门槛（默认 50%）的微调；
- "新类目"判定的查询缓存粒度（consumer 实例内 Map 即可）；
- 路由报表的 SQL 组织与 UI 卡片布局；
- 自动抽检在 done 翻转点的具体接入位置（syncRoundStatus 内或调用侧）；
- confidence_gate 阈值 0.15 按实现时真实分布微调（记录理由）。

## 11. 验收要点

- cascade 轮次创建：恰好 2 个不同 enabled config 才通过；`routing` 缺省时按默认值生效；老模式轮次行为逐字节不变；
- 主力模型全量出票，兜底模型仅在被触发 pair 上出票；`llm_cascade_routings` 每 pair 至多一行且与决策一致；
- 未触发 pair 单票定稿，gold source='llm' 且 routing 行 decision='finalize_single'；触发 pair 两票一致定稿、分歧进仲裁；
- 审计流确定性：同一 (pair_id, round_id) 重复判定结果一致；audit_ratio=0 时无审计触发，=1 时全量触发；`new_category_ratio=0` 时无新类目触发、=1 时新类目全量触发，抽样与审计流互不占额；
- 主票 confidence 缺失或 confidence_gate≠1 时置信度触发器不生效，切片/审计触发不受影响；
- confidence 字段非法（越界/非数字）→ job failed（invalid_response），不产生 vote；
- 校准 run 完成后 kappa/ece/confidence_gate 落库正确（手算小样本可对拍）；无 confidence 的旧 run 不受影响；
- 兜底配置禁用时不阻塞轮次，routing 行 note='secondary_unavailable' 且报表计数正确；
- cascade 轮次 done 后自动产生抽检任务，单票 pair 占比显著高于其在轮次中的自然占比（加权生效）；
- 推翻率达阈值时按 action 产生 audit_log 或配置停用；
- 评分员视图不出现 judging/routing/报表任何字段（双盲回归）；
- 路由报表各项计数与 routing 行一致，token 节省 = 单票定稿数/总 pair 数。
