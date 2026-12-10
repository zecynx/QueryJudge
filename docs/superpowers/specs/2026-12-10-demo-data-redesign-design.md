# QueryJudge Demo 数据重设计：Landing 耳机案例 · HAI 多轮演进

日期：2026-12-10
状态：已批准
范围：`packages/core/src/demo/**`、`packages/web` 运行台、demo 相关测试与文档。不改判定语义、不改数据库 schema、不改 Landing 文案。

## 1. 意图与为什么

演示面向**搜索负责人**，目标是在 3 分钟内讲清三件事：

1. 同一套固定查询集可以跨版本反复评测，指标可对比、可下钻。
2. HAI 四模式（双人评 → AI + 人 → AI 双评 → AI 级联）如何逐步降低人工与 Token 成本。
3. 降本不是降质：校准门禁、黄金题、双盲仲裁、审计重评与失效复用共同兜底。

Landing Page 的示例案例是「耳机类目排序改版 · 第 2 轮」，查询集「耳机类目 · 核心查询集」，并展示了 NDCG / Precision / MRR、四种模式、四道质量闸门与 AI 成本杠杆。当前 demo 是 26 条宽类目查询、5 轮、每轮 78–130 对，且第 3 轮人工、第 4/5 轮级联的叙事与 Landing 不一致；运行台健康卡也缺少黄金题与失效队列数据。这次把 demo 改成 Landing 的“活案例”，并让最新工作台的数据入口（焦点轮次、最近草稿、失效队列）都有真实数据。

## 2. 目标

- 一个项目、一个固定查询集：10 条耳机类目查询 × Top 10 = **100 对/轮**。
- 6 条轮次全部引用同一查询集：
  1. 第 1 轮 · 人工双盲基线（done）
  2. 第 2 轮 · AI + 人（done，对应 Landing 的“第 2 轮”）
  3. 第 3 轮 · AI 双评（done）
  4. 第 4 轮 · AI 级联（done）
  5. 第 5 轮 · AI 级联回归（arbitrating，运行台焦点）
  6. 第 6 轮 · 下一版召回（draft，带失效队列）
- R2/R3 体现高复用降人工；R4/R5 体现级联单票降 AI 调用；R6 体现失效确认与继续编辑。
- 指标走势与 Landing 示例同向：R1 → R2 达到 Landing 的 0.612 → 0.658 / 0.74 → 0.81 / 0.69 → 0.72 量级，R5 相对 R1 全面提升，且至少一条长尾查询在最近两轮出现可下钻的回落。
- 质量证据完整：2 个已校准 AI 评分员、20 道黄金题、30 次任务内黄金题、审计重评（含 1 次翻案并被仲裁修正）、双盲仲裁与绩效数据。
- 运行台焦点优先 `rating / arbitrating / collecting`，没有活动轮次时才显示草稿；新增“最近草稿”入口，点击进入草稿轮次的失效确认队列。
- 运行台焦点健康卡与轮次详情 QC 卡按轮次模式切换一致率口径：级联轮显示“第二票一致率”，人工 / 人机轮显示“人工双评一致率”，AI 双评轮显示“AI 双评一致率”。
- 保持官方 demo 每日重置、写守卫与角色边界；重置可清掉访客创建的数据。

## 3. 非目标

- 不新增第二个项目；不做成员停用/邀请演示；不 seed API Token（demo 账号仍禁止发 token）。
- 不新增判定模式、数据库字段、迁移或评测口径。
- 不修改 Landing Page 文案、Landing 示例数字或视觉。
- 不伪造指标：所有 NDCG / Precision / MRR / 覆盖率 / Token 节省都从种子里的真实 rank、grade、judgment、label 计算。
- 不为了填满健康卡在 AI-only 轮次里伪造“双人初始票”。级联轮的健康卡改用真实的“第二票一致率”（QC 的 `llm` 块 / 路由报表），只有人工轮才显示人工双评一致率；人机轮沿用人工双评口径，样本不足时如实显示“样本不足”。
- 不更新 `scripts/demo/seed.mjs` 这条旧的本地 D1 脚本；它不属于官方 demo 种子路径。
- 不新增标注练习轮。标注员入口保留准入考试、我的记录、查询库与历史轮次浏览；另用 R5 的 4 个待提交审计重评任务保证 rater 登录后有真实可做的题（见 7.5）。

## 4. 反目标

- **每轮都换一批商品，复用率接近 0**：无法体现增量复用。
- **每轮商品几乎不变，复用率 100%**：级联没有新样本可跑，路由报表为空。
- **把失效对放进非 draft 轮次**：失效队列只能确认、不能处置，交互会 409。
- **让最新草稿抢走运行台焦点**：首屏健康卡会全部为空，违背“运行台讲当前运行状态”。
- **在种子中写死 API 返回的指标数字**：指标必须由评测数据自然计算。
- **用 `token_savings` 掩盖复用**：复用与级联是两个独立成本杠杆，报表各说各的真实口径。

## 5. 约束

- 判分 4 级制（0–3）；query 文本中文；商品标题/价格/属性为真实感中文电商语料。
- 所有 demo 行使用固定 `demo-` 前缀 ID，seed 幂等（wipe + 重灌）。
- D1 绑定参数上限 100；批量写继续走 `batchInChunks`（每批 50 条语句），IN-list 分块沿用仓库惯例。
- 每轮 100 对；商品池与每轮排名由固定夹具决定，不能用随机数导致每日重置后指标漂移。
- 指标测试只断言 API 计算结果，不在实现里硬编码 report。
- demo 密码哈希仍用 PBKDF2；与本次数据无关。
- 测试命令：`pnpm --filter @queryjudge/core test`、`pnpm --filter web test`、`pnpm --filter web build`。

## 6. 方案取舍

| 方案 | 内容 | 取舍 |
|---|---|---|
| **A（选定）** | Landing 耳机案例，10 查询 × Top 10 = 100 对/轮，5 条主线 + 1 条失效草稿 | 叙事最集中，与 Landing 一致；需要重写现有 26 查询语料与测试 |
| B | 保留 26 条宽类目查询，抽 10 条固定集，按四模式演进 | 数据更杂，和 Landing 不是同一个案例；搜索负责人难以对号入座 |
| C | 在 A 上再加抓取中轮次、第二项目、成员停用、API Token 等全功能面 | 覆盖最全，但焦点被稀释，演示从“一个案例”变成“功能巡检” |

**运行台焦点取舍**（用户已选 C）：

- A：失效草稿放最后，接受焦点变成草稿；首屏健康卡全空。
- B：失效草稿放 R5 之前，焦点保持级联回归；草稿不在最后。
- **C（选定）**：草稿仍是最后一条；焦点优先活动轮次（rating / arbitrating / collecting），没有活动轮次时才看草稿，最后看完成轮次。另加“最近草稿”入口。

## 7. 数据设计

### 7.1 项目与查询库

- 项目：`电商搜索相关性测评（演示）` 保留，展示名可改为 `耳机类目排序改版（演示）`；为了搜索负责人一眼对上 Landing，建议改名为后者。
- 查询库：10 条耳机查询，`category` 用**耳机子类目**（不是全部设为“耳机”），这样级联的 slice 规则可以只覆盖一个小类目；频次与 query type 如下（frequency 用于指标加权与分层）：

| # | 查询 | category | query_type | frequency | 分层 |
|---|---|---|---|---|---|
| 1 | 无线降噪耳机 | 头戴耳机 | product_seek | 5200 | head |
| 2 | 入耳式降噪耳机 | 真无线耳机 | product_seek | 4800 | head |
| 3 | 适合小耳道的无线耳机 | 真无线耳机 | long_tail | 900 | tail |
| 4 | 头戴式蓝牙耳机 | 头戴耳机 | product_seek | 2600 | mid |
| 5 | 运动防水蓝牙耳机 | 真无线耳机 | product_seek | 2100 | mid |
| 6 | 有线降噪耳机 | 有线耳机 | product_seek | 1500 | mid |
| 7 | 游戏耳机 低延迟 | 游戏耳机 | product_seek | 1800 | mid |
| 8 | 骨传导耳机 跑步 | 骨传导耳机 | long_tail | 700 | tail |
| 9 | 儿童耳机 护耳 | 儿童耳机 | long_tail | 500 | tail |
| 10 | 耳机替换耳罩 | 耳机配件 | category_browse | 300 | tail |

- 级联的 `slice_categories` 固定为 `["儿童耳机"]`，匹配的是**商品快照 category**。让查询 #9「儿童耳机 护耳」在 R4/R5 的 10 个召回商品全部是 `儿童耳机` 商品且全部为新鲜对，因此 R4/R5 各产生 10 个 slice 升级；复用对没有 routing 行，不参与 slice。剩余升级来自 confidence / audit。
- 为避免 `new_category_ratio` 把未见过的新商品类目也当成 slice，R4/R5 的 `new_category_ratio` 设为 `0`；所有商品类目在前几轮已出现。若实现时发现指标或漏斗不协调，可把 slice 换成另一个有 10 个商品且全部新鲜的子类目，但不能把商品 category 全设成同一值，否则 slice 会把全部新鲜对升级。

- 固定查询集：`耳机类目 · 核心查询集`，ID 继续用 `demo-qs-benchmark`；用真实 `drawSample` 生成，`method = stratified`，`tiers = { head: 0.2, mid: 0.4, tail: 0.4 }`，配额 `head: 2 / mid: 4 / tail: 4`，seed 固定。由于库内恰好 10 条，集合成员覆盖全部 10 条，`inclusion_prob = 1`；页面仍展示分层与抽样来源。
- 删除旧的 `demo-qs-traffic`（PPS 流量集），避免第二套查询集分散“同一查询集”叙事；查询集页只保留这一套，`referenced_rounds = 6`。
- 3 条 Landing 查询（#1、#2、#3）保持在集合内，且 R2 的 `无线降噪耳机` Top 4 与 HeroBoard 示例对齐：头戴式 3、入耳式 2（人工复核）、有线 1、替换耳罩 0。

### 7.2 商品池与排名

- 商品池建议 80–100 个耳机类 SKU，覆盖：头戴降噪、入耳 TWS、有线、游戏、骨传导/开放式、儿童、配件（耳罩/线材/收纳）。新鲜样本按 query 可召回量分配，不要机械地每条 query 每轮都塞 7 个新品；头部 query 可多、尾部/配件 query 可少，聚合仍满足 R4 70 / R5 60 个新鲜对。
- **商品快照 category 必须用商品形态子类目**，因为级联 slice 匹配的是 `product_snapshots.category`（见 `packages/core/src/llm/routing.ts`），不是 query category。建议枚举：`头戴式耳机 / 真无线耳机 / 有线耳机 / 游戏耳机 / 骨传导耳机 / 儿童耳机 / 耳机配件`。query 的 category 仍用 7.1 的查询子类目，用于指标分桶；两者不要混用。
- 每个商品带 `productId / title / category / price / attrs`；attrs 至少包含品牌、类型、连接方式、降噪、防水、低延迟等可解释属性。
- 每轮排名 = 10 条查询 × 10 个商品，rank 1–10。商品可以跨查询复用，但 `(query, product)` 对决定标签复用。
- 每轮排名由固定夹具指定，不使用随机数；同一商品在不同轮次可以换 rank（排名变化驱动指标变化，但标签可复用）。
- 新鲜样本来自新 `(query, product)` 对：每轮引入一部分新商品/新组合；不通过改价格制造失效来充当新鲜样本。
- 关键商品与关键 `(query, product)` 可写显式 grade override；其余按商品属性与查询意图的规则打分（0–3），确保语义合理（配件不会在“无线降噪耳机”下拿 3 分）。

### 7.3 轮次矩阵

所有轮次引用同一查询集；每轮 100 对。

| 轮次 | 模式 | 状态 | 复用 | 新鲜 | 人工常规票 | AI 票 | 关键证据 |
|---|---|---|---:|---:|---:|---:|---|
| R1 第 1 轮 · 人工双盲基线 | human | done | 0 | 100 | 200 | 0 | 80 对一致、20 对仲裁；基线指标 |
| R2 第 2 轮 · AI + 人 | human_llm | done | 70 | 30 | 30 | 30 | 24 对人机一致、6 对仲裁；Landing 的“第 2 轮” |
| R3 第 3 轮 · AI 双评 | llm_panel | done | 80 | 20 | 0 | 40 | 16 对双 AI 一致、4 对仲裁 |
| R4 第 4 轮 · AI 级联 | llm_cascade | done | 30 | 70 | 0 | 70 + 21 | 49 单票 / 21 升级；3 次审计重评，1 次翻案修正 |
| R5 第 5 轮 · AI 级联回归 | llm_cascade | arbitrating | 40 | 60 | 0 | 60 + 18 | 42 单票 / 18 升级；1 个待仲裁 |
| R6 第 6 轮 · 下一版召回 | llm_cascade | draft | 95 | 5 失效 | 0 | 0 | 失效队列 5 条；95 对已复用 |

说明：

- R1 为文件导入基线（`search_source_id = null`）；R2–R6 走 `demo-ss-es` 搜索源，每轮 10 条 fetch job 全部 success，轮次详情可见抓取进度。
- R4 的 30 复用 = 之前轮次已定稿的标签；70 新鲜 = 新版召回带来的新 `(query, product)` 对。R5 的 40 复用 / 60 新鲜同理。
- 级联触发器按轮次拆分：R4 共 21 个升级 = slice 10（儿童耳机全部）+ confidence 4 + audit 7（约 70×10%）；R5 共 18 个升级 = slice 10 + confidence 2 + audit 6（约 60×10%）。每行只带一个 trigger，测试可精确断言。`audit_ratio = 0.1`、`confidence_threshold = 0.8`、`new_category_ratio = 0`。
- R6 的 100 对 = 95 自动复用 + 5 invalidated；五个失效商品在标题/价格上与 R5 快照不同，`prev_grade/prev_fingerprint` 指向 R5 标签，队列可展示逐字段 diff。
- R6 保留 `draft` 状态，用户在失效队列选择 `rejudge` 或 `reuse` 后才能启动。**R6 不预置 pending 新样本**：5 条全部 `reuse` 时轮次直接 100% 定稿，`start` 会立即 sync 成 done；选 `rejudge` 时现有 invalidations 路由会为这 5 对 enqueue LLM jobs，再 `start` 进入 rating。这样“解析失效 → 启动”不会悬空，也不需要改 `start` 的入队语义。

### 7.4 成本口径

不新增指标，只让现有口径自然成立：

- R1：200 张人工常规票。
- R2：30 张人工常规票 + 30 张 AI 票；相对 R1 人工常规票下降 85%。
- R3：0 张人工常规票 + 40 张 AI 票（双模型各一票）。
- R4：70 个新鲜对，49 个单票定稿、21 个升级复评；`token_savings = 49/100 = 49%`，升级率 21%。相对全量双 AI（200 票）实际 AI 调用 91 次。
- R5：60 个新鲜对，42 个单票定稿、18 个升级复评；`token_savings = 42/100 = 42%`，升级率 18%。相对全量双 AI 实际 AI 调用 78 次。
- R6：95 对复用零调用；剩余 5 个失效对等待 reuse/rejudge 处置。

**叙事必须同时说复用与级联**：R4/R5 的 `token_savings` 分母包含复用对，所以数值不是“新样本单票率”；页面上的覆盖率条负责展示复用，路由卡负责展示单票/升级。README 与轮次名称不能把 49%/42% 说成“新样本单票率”。

### 7.5 质量数据

- 黄金题库：从 R1 的 active 标签抽 20 题，保留理由；`use_count` 由任务内黄金题累加。
- AI 评分员：
  - `演示评分员 mini`：`demo-judge-mini`，17/20 正确，κ 与 ECE 由 items 计算，`confidence_gate = 1`。
  - `演示评分员 pro`：`demo-judge-pro`，19/20 正确，κ / ECE / gate 由 items 计算，`confidence_gate = 1`。
  - 两个校准 run 均 done，20 items，createdAt 早于 R2。
- 任务内黄金题：
  - R1 10 次（9 对）、R2 8 次（8 对）、R4 6 次（6 对）、R5 6 次（6 对）；共 30 次、29 对。
  - 写入 `golden_results`（context=`in_task`）并挂到对应 round 的 golden assignment；R5 的 6/6 让运行台焦点健康卡的黄金题准确率为 100%。
  - 不做成员停用；所有 rater qualification 保持 qualified。
- 仲裁：
  - R1 20 个分歧对全部仲裁定稿；R2 6 个；R3 4 个；R4 3 个 LLM 分歧 + 1 个审计翻案；R5 1 个待仲裁。
  - R5 的待仲裁对没有 active label，`status = arbitration`，供 demo 管理员现场处理。
- 审计重评：
  - R4 3 个 `resample_records`，其中 1 个 `overturned = 1`：该对从单票定稿被人工重评翻案，随后仲裁写 version 2 active label；metrics 的 `resample_overturns = 1`。
  - R5 2 个 `resample_records`，`overturned = 0`，证明审计通过。
  - R1 保留 2 个 0 翻案记录，并让它们落在 R1 的两个仲裁定稿对上：既给绩效页的“重评翻案率”提供数据，也让仲裁员的 `upheld_rate` 非空（2 维持 + 1 翻案 = 66.7%）。
  - 另在 R5 为 demo 标注员 seed **4 个待提交的 `kind = "resample"` assignment**（status=`assigned`，分别落在 4 个没有重评记录的 finalized fresh pair 上）；它们不计入已提交的 2 条 `resample_records`，也不改变 R5 的指标。标注员登录后任务队列优先返回这些审计重评任务，形成“人工抽检 AI 结果”的真实闭环；提交后按现有重评语义写 judgment + record，可能与标签一致或翻案。R5 的 6 次任务内黄金题也来自这轮人工审计会话，因此“焦点轮黄金题 6/6”与“标注员有题可做”是同一段行为。
- 绩效：
  - 4 名标注员（demo rater + 3 个 fake）均有完成量、双人一致率、被仲裁推翻率、重评翻案率、黄金题准确率。
  - 1 名仲裁员有 20+ 次仲裁，维持率由数据计算。
  - 2 个 LLM 评分员有判分量、被推翻率、与定稿一致率。
- 不 seed 成员停用；QC 的 suspended 列表为空。

### 7.6 指标目标

指标全部由 rank + grade 计算。目标：

- R1：NDCG@10 ≈ 0.612，Precision@10 ≈ 0.74，MRR ≈ 0.69。
- R2：NDCG@10 ≈ 0.658，Precision@10 ≈ 0.81，MRR ≈ 0.72。
- R3：NDCG@10 ≈ 0.666，Precision@10 ≈ 0.82，MRR ≈ 0.726。
- R4：NDCG@10 ≈ 0.674，Precision@10 ≈ 0.83，MRR ≈ 0.733。
- R5：NDCG@10 ≈ 0.680，Precision@10 ≈ 0.836，MRR ≈ 0.738（按 99 个已定稿对计算）。
- R5 vs R4：至少一条长尾查询（建议 `适合小耳道的无线耳机`）NDCG 下降约 2%，其余 query 上升，供 compare 面板展示“总体升、单 query 降”的下钻叙事。

约束：

- 测试对 R1/R2 目标值允许 ±0.002（浮点/加权舍入）；R3–R5 只要求单调改善与 R5 > R1。
- 如果无法同时精确满足 R1/R2 三个目标，优先保证 NDCG@10 与 Precision@10，MRR 允许 ±0.01；README 使用实际计算值，不写死示例。
- 不在 API/seed 中直接写 report 数字；必须由 `resolveRoundGrades` 同一路径计算。

### 7.7 实施裁决（2026-12-10）

固定 10 条查询频次与 4 级判分下，部分 Landing 目标不可同时达到；为保持“数据可复算、不写死 API”，实施时按以下裁决落地并在测试中钉住实际值：

- R1：0.612 / 0.74 / 0.69 不可同时满足（精度 0.74 时 NDCG 下界约 0.635；NDCG 0.612 时精度上限约 0.60）。保留 Precision 0.7382 与 MRR 0.6908，实际 NDCG 0.6233。
- R2：Landing hero board 的 Top 4 必须为 3/2/1/0，q1 的 NDCG 下界被抬到约 0.84，因此 0.658 不可达。实际 0.7197 / 0.8103 / 0.7194；R3 0.7300 / 0.8211 / 0.7300，保持单调。
- R4 / R5：在真实商品池与可解释 grade 下，绝对 NDCG 目标整体上移；R4 实际 0.7500 / 0.8294 / 0.7394，R5 实际 0.8270 / 0.8359 / 0.8824。R5 vs R4 的 compare 只保留「适合小耳道的无线耳机」一条约 -1.7% 的回落，其余查询均上升。
- R6：R5 的待仲裁 key 不进入 R6；seed 用同 query 的旧 active label 替换，保证 R6 为 95 复用 + 5 失效 + 0 pending。快照 `captured_at` 跟随轮次 `created_at`，失效队列的上一版快照稳定落到 R5。
- Landing 文案与示例数字按 §3 保持不变；运行台与轮次详情展示实时计算值。

## 8. 运行台改动

### 8.1 焦点选择

`packages/core/src/routes/dashboard.ts` 的 `pickDashboardFocus` 与 `packages/web/src/utils/dashboard.ts` 的 `pickFocusRound` 同步改为：

1. `status ∈ {rating, arbitrating, collecting}`：取 createdAt 最新。
2. 否则 `status = draft`：取最新。
3. 否则取最新轮次（含 done）。

时间相同用 id 打破平局，保持现有 `newestFirst` 约定。这样 R6 草稿最新但焦点仍是 R5 arbitrating。

### 8.2 最近草稿入口

- DashboardPage 在焦点卡之后、健康信号之前，增加一个只在 `canManage` 时显示的“最近草稿”卡片。
- 数据来源：`rounds` 中 `status === "draft"` 的最新一条；无需改 dashboard API。
- 卡片内容：轮次名称、状态徽标、`已定稿 X / 100 对`（`pairCounts.finalized`，R6 的 95 对来自自动复用）、`N 个失效待确认`（`pairCounts.invalidated`）、创建时间、主按钮“继续编辑”。不额外请求 progress 接口来区分复用/新评；详细复用拆分在轮次详情看。
- 如果最近草稿就是当前焦点（没有活动轮次时），不重复显示。
- 点击跳转 `/projects/:id/rounds/:roundId?tab=quality`；RoundDetailPage 支持从 `tab` query 初始化 activeTab（只接受 `overview / quality / metrics / routing` 中当前角色可见的 tab），让用户直接看到失效队列。
- 无草稿时不渲染，不占位。
- 新 i18n keys：`page.dashboard.draft.title/description/continue/invalidations/reused`；焦点描述改为“优先展示评定/仲裁/抓取中的轮次；没有时展示最近草稿，最后展示最近完成轮次”。

### 8.3 可访问性

- 草稿卡使用原生 `button` 或带 `aria-label` 的卡片按钮；失效数用文本而非仅靠颜色。
- 焦点描述、草稿按钮、tab query 都进组件测试。

### 8.4 健康卡按轮次模式切换

运行台首屏健康卡的第一张“一致率”卡、运行台深入分析的“质量信号”卡、轮次详情 QC 卡，统一按模式选择口径：

| 模式 | 标签 | 数据源 | 说明 |
|---|---|---|---|
| `llm_cascade` | 第二票一致率 | 路由报表 / QC `llm.agreementRate` | 只看升级复评的双票；单票定稿不入分母 |
| `human` | 人工双评一致率 | QC `agreementRate` | 现有双人初始票口径 |
| `human_llm` | 人工双评一致率 | QC `agreementRate` | 人机轮每对只有 1 张人票，通常为“样本不足”；不新造人机一致率 |
| `llm_panel` | AI 双评一致率 | QC `llm.agreementRate` | 双 AI 各一票；现有 QC `llm` 块已有数据 |

配套 Kappa：

- `human` / `human_llm` 显示人工 Kappa 与现有阈值提示。
- `llm_cascade` 显示第二票 Kappa（QC `llm.kappa`），`llm_panel` 显示 AI 双评 Kappa；两者不套用人工 Kappa 阈值，提示为“基于 {pairs} 对双票样本”。
- 数据不足时统一显示“样本不足”，不显示 0。

后端聚合：

- `computeDashboardHealth` 的 `routing` 增加 `two_vote`、`second_vote_agreed`、`second_vote_agreement_rate`（级联焦点首屏使用）。
- `computeDashboardHealth` 增加 `llm: { pairs, agreed, agreementRate, kappa } | null`（AI 双评焦点首屏使用；数据来自与 QC 相同的双 LLM 票口径）。
- 轮次详情不新增接口：`GET /api/rounds/:id/qc` 已返回 `llm` 块；QcPanel 接收 `mode` prop 选择展示。
- 运行台深入分析不新增接口：展开后加载的 QC report 已含 `llm`；页面用 `focusRound.judging.mode` 选择。

前端行为：

- 首屏健康卡：`effectiveAgreement` 由模式决定；cascade 用 `health.routing.second_vote_agreement_rate`，panel 用 `health.llm.agreementRate`，human/human_llm 用 `health.agreement.rate`。
- 深入分析质量卡与 QcPanel：同一映射；Kappa 同步切换。
- 级联轮不再显示“双评一致率 / 样本不足”；R5 首屏应显示第二票一致率 17/18 = 94.4%，hint “双票 17 / 18 对一致”。
- 人机轮（R2）显示“人工双评一致率 / 样本不足”，这是真实口径，不是加载失败。

## 9. 文件与测试

### 9.1 主要改动

| 文件 | 内容 |
|---|---|
| `packages/core/src/demo/constants.ts` | R6 ID、查询集/搜索源/评分员常量保持或补齐 |
| `packages/core/src/demo/fixtures.ts` | 10 条耳机查询、80–100 个商品池、每轮排名与 grade 计划 |
| `packages/core/src/demo/seed-base.ts` | 项目名、查询库、固定查询集、2 个搜索源、用户/资格 |
| `packages/core/src/demo/seed-rounds.ts` | 6 轮种子、四种模式、复用/仲裁/黄金题/重评/失效 |
| `packages/core/src/routes/dashboard.ts` | 焦点优先级 |
| `packages/core/src/dashboard/health.ts` | 一致性聚合：routing 第二票、LLM 双票 |
| `packages/web/src/utils/dashboard.ts` | 焦点优先级（前端 fallback） |
| `packages/web/src/pages/DashboardPage.vue` | 最近草稿卡、跳转、焦点描述、模式化健康卡 |
| `packages/web/src/pages/RoundDetailPage.vue` | `?tab=` 初始化、把 mode 传给 QcPanel |
| `packages/web/src/components/QcPanel.vue` | 模式化一致率 / Kappa |
| `packages/web/src/locales/zh-CN.ts` | 新文案 |
| `README.md` / `CHANGELOG.md` | demo 段落与变更记录 |

### 9.2 核心测试

- `demo-seed-base.test.ts`：10 条查询；一个 stratified 查询集 10 成员、head/mid/tail = 2/4/4；搜索源；两个 demo 账号；无 API token。
- `demo-seed-rounds.test.ts`：
  - 6 轮、状态、模式、createdAt 顺序。
  - R1 100 对全部 finalized，200 张 human 初始票，20 仲裁。
  - R2 70 reused、30 fresh；30 human + 30 LLM；24 human_llm 标签、6 arbitration 标签。
  - R3 80 reused、20 fresh；40 LLM 票；4 arbitration 标签。
  - 每个 active label 全局唯一；每个 finalized 对恰一条 active label。
- `demo-seed-cascade.test.ts`：
  - R4 100 对、30 reused、70 fresh；49 finalize_single、21 escalate；triggers = slice 10 / confidence 4 / audit 7；token_savings 0.49；R5 40 reused、60 fresh；42/18；triggers = slice 10 / confidence 2 / audit 6；token_savings 0.42；1 个 pending arbitration。
  - 审计触发对的两票一致；商品类目为儿童耳机的全部 10 个新鲜对升级（复用对没有 routing 行）。
  - R4 的 3 条 resample，1 条 overturned=1 且已仲裁为 v2；R5 2 条 overturned=0。
  - R5 另有 4 个 status=assigned、userId=demo rater 的 resample assignment，且对应 pair 没有已提交 resample record；demo rater 的 `GET /tasks/next` 能领取其中一条。
- 新 `demo-seed-invalidations.test.ts`：
  - R6 100 对，95 reused、5 invalidated、0 pending；启动路径见 7.3。
  - 5 条 invalidated 的 prevGrade/prevFingerprint 非空，当前指纹不同，上一快照在 R5，`changed_fields` 至少包含 title/price。
  - R6 是 draft；resolve API 可对 5 条执行 rejudge/reuse（测试可只验证 GET + 一条 resolve）。
- `demo-seed-metrics.test.ts`：
  - API 计算 R1/R2/R3/R4/R5 的 metrics，R1/R2 目标值 ±0.002（或裁决后的容差）。
  - compare R1→R2、R4→R5；R5 至少一条 query delta < 0。
  - R5 routing report / progress / golden health；dashboard focus R5 而非 R6。
- `dashboard.test.ts`（core）：焦点优先级；R6 最新 draft 不影响 R5 焦点；dashboard 返回 6 轮；R5 `health.routing.second_vote_agreement_rate = 17/18`、`two_vote = 18`；`health.llm` 口径与 QC `llm` 一致。
- `utils/dashboard.test.ts`（web）：active > draft > done；同时间 id 平局。
- `DashboardPage` 测试：管理者看到最近草稿卡与失效数，点击 push 到 `?tab=quality`；rater 看不到；无草稿时不渲染；焦点仍是 R5。健康卡：cascade 焦点显示“第二票一致率 94.4%”，human fixture 显示“人工双评一致率”，panel fixture 显示“AI 双评一致率”；人机 fixture 显示“样本不足”。
- `QcPanel` 测试：human 模式显示人工一致率/Kappa；cascade 模式显示第二票一致率/Kappa；panel 模式显示 AI 双评；数据为 null 时显示“样本不足”而非 0。
- `RoundDetailPage` 测试：`?tab=quality` 直接激活质量 tab；非法 tab 回落 overview；mode 传给 QcPanel。
- `pageSubtitles` / i18n key 测试按仓库惯例补齐。

### 9.3 验收命令

```bash
pnpm --filter @queryjudge/core test
pnpm --filter web test
pnpm --filter web build
```

本地收尾：

1. 重新 seed 本地 demo（通过 `POST /api/demo/reset` 或启动时 demo seed），确认访客手动创建的测试轮次被清掉。
2. 浏览器走查（管理员）：
   - 运行台焦点 R5；健康卡显示第二票一致率 94.4%、黄金题 100%、升级率 18%、Token 节省 42%。
   - 最近草稿卡显示 R6、95 定稿、5 失效；点击进入质量 tab 的失效队列。
   - R1/R2/R3/R4/R5 详情与 compare 面板指标自然；R5 待仲裁可提交。
3. 浏览器走查（标注员）：考试、我的记录、查询库可用；不显示草稿卡与管理健康卡。

## 10. 交给实现者的事项

- 具体商品池文案、每轮排名表、grade override 的具体取值。
- 在满足第 7.6 目标的前提下，选择 R3–R5 的精确指标与单 query 回落对象。
- 失效商品的具体字段变化（价格/标题组合）与 5 条示例的商品选择。
- 黄金题 20 题的具体抽样、30 次 in-task 分配的 rater 选择。
- 测试拆分方式（可合并/拆分文件），但必须覆盖第 9.2 的不变量。
- 若 100 对 × 6 轮的种子在 D1 测试中过慢，允许把批量写拆得更细，但不允许减少每轮 100 对或改变指标口径。

## 11. 已由用户拍板的决定

- 方案 A：Landing 耳机案例，10 查询 × Top 10 = 100 对/轮。
- 6 轮：R1 人工基线 → R2 AI + 人 → R3 AI 双评 → R4 AI 级联 → R5 AI 级联回归 → R6 失效草稿。
- 失效队列放在最后一个 draft 轮次，带 5 个失效示例。
- 不新增第二个项目；不做成员停用。
- 方案 C：草稿仍是最后一条；运行台焦点优先活动轮次，草稿不抢焦点。
- 运行台新增“最近草稿”入口，点击继续编辑。
- 运行台焦点健康卡与轮次详情 QC 卡按模式切换：级联“第二票一致率”，人工/人机“人工双评一致率”，AI 双评“AI 双评一致率”。
