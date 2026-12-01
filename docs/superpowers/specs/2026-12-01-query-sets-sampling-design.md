# Query Set 与抽样设计（含二期 badcase 治理）

日期：2026-12-01
状态：待评审（builder check 后定稿）

## 1. 意图与背景

电商场景的 query 量级巨大且呈重尾分布，当前系统创建轮次时**只能评整个 query 库**（`rounds.ts` 搜索源轮次写死 "the round's query set is the project's full query library"），没有任何子集选择能力。这导致：

- 成本不可控：库累积增长，每轮评全库，违背"边际成本随轮次递减"的设计目标（设计文档 §1）；
- 无法分层：随机/全量都无法保证长尾相关性问题的暴露；
- 样本不可复现：离线挑样本不留痕，轮次对比缺乏统计基础；
- 指标加权无根：metrics 默认 `weight=frequency`，但加权要求已知抽样概率。

用户的两种评测节奏都要支持：**基准集复跑**（同一集合跨轮次对比搜索版本）与**新鲜样本**（每轮新抽，发现新问题）。同时 badcase 治理需要纳入设计：发现的问题 query 要沉淀为回归集，且历史 badcase 分布要指导后续定向抽样。

## 2. 目标 / 非目标 / 反目标

**目标**
- query set 成为项目级资产：命名、冻结、可复用、可审计；
- 创建方式 v1 覆盖：简单随机、分层随机（自动分位 / 手动阈值）、PPS（频次成比例）；
- 轮次创建可引用 query set；不传则维持全库行为（向后兼容）；
- 每个集合成员持久化入样概率与来源，抽样规约（方法/分层/配额/seed/库快照）随集合存档；
- 二期：badcase 圈选入集（fork 版本语义）、定向发现抽样。

**非目标**
- 集合成员的增删编辑 UI（冻结语义；追加走 fork）；
- badcase 修复流程管理（状态流转/指派/归因标签）——属 bug tracker，平台只拥有"发现的数据支撑"与"验证的复读能力"；
- 从库外抽样（日志先走 query 导入进库，再抽）；
- 文件导入轮次的改造（其 query 基础由文件隐式定义，已物化于 pairs；统一进集合体系留待将来）；
- metrics 模块的加权公式改造（v1 只存好入样概率，不动计算）。

**反目标（做了就算失败）**
- 集合做成"库的实时视图/动态过滤器"——违反证据冻结不变量；
- 允许原地修改集合成员——破坏跨轮对比语义（轮次 12 与轮次 15 引用同名集合但成员不同，指标对比失真）；
- 抽样发生在查询时而非创建时——轮次不可复算。

## 3. 约束

- D1 单语句绑定变量上限 100：批量插入沿用现有分块模式（参照 `persist-pairs.ts` 的 `INSERT_CHUNK_SIZE` 与 `queries.ts` 的 12 行/句）；
- 规模假设（设计文档 §5）：单轮 ≤2k query，库预计 ≤20 万 query。抽样需要对库分布做全量扫描（id, frequency, category, query_type），20 万行 × 4 列在 Worker 内存内可行；超过 20 万给出明确报错（非目标外推）；
- 权限沿用 query 导入：`tenant_admin` / `project_manager`（`requireRole`），读取列表/详情同样限管理角色（评分员不可见，避免污染双盲）；
- 无外部依赖：seeded RNG 用 20 行内的 mulberry32/xorshift 实现。

## 4. 方案取舍（Approaches）

| 方案 | 内容 | 结论 |
|---|---|---|
| A1 抽样导出工具 | 库页面抽样 → 导出 CSV → 线下抓结果 → 文件导入轮次 | 否决：架空 connector 自动抓取；样本与轮次关联断裂 |
| A2 轮次内抽样规约 | 创建轮次传 `{method, size, seed}`，系统抽取并物化，规约存 round.config | 否决：seed 重放不可靠（库增长后同 seed 抽出不同集合），给不了基准复跑 |
| **B query set 实体（选定）** | 命名冻结集合，抽样向导创建，轮次引用 | **选定**：唯一同时干净服务"基准复跑"与"新鲜样本"的形态；与"判定集资产化"主线一致；`fetch_jobs` 已是天然物化层 |

用户已确认两种节奏都要，且设计需涵盖二期（badcase 治理结合）。

## 5. 数据模型

### 5.1 `query_sets`

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | uuid |
| project_id | text FK→projects | 项目隔离 |
| name | text | 用户命名，如「Q4 基准集 v1」 |
| description | text null | |
| method | text enum | `'random' \| 'stratified' \| 'pps'`；二期增 `'badcase_collect' \| 'targeted'` |
| spec | text JSON | 完整抽样规约，见 §5.3 |
| parent_set_id | text null FK→query_sets | 二期 fork 来源 |
| created_by | text | user id |
| created_at | timestamp | |

索引：`(project_id, created_at)`。

### 5.2 `query_set_members`

| 列 | 类型 | 说明 |
|---|---|---|
| query_set_id | text FK | 复合 PK 之一 |
| query_id | text FK→queries | 复合 PK 之一 |
| stratum | text null | 抽中所在层（如 `head`/`mid`/`tail` 或手动层名；random/pps 为 null） |
| inclusion_prob | real | 入样概率（0,1]。**必须现在做**：PPS 与分层等量的权重公式不同，事后无法从成员列表反推 |
| source | text | v1 恒为 `'sampled'`；二期：`'badcase_low_ndcg' \| 'arbitration_overturn' \| 'resample_overturn' \| 'manual'` |
| source_round_id | text null | 二期：badcase 信号来源轮次 |
| note | text null | 二期：圈选备注 |

索引：`(query_set_id)`、`(query_id)`。

### 5.3 spec JSON（v1 示例）

```json
{
  "method": "stratified",
  "seed": 42,
  "library_size": 53210,
  "drawn_at": "2026-12-01T08:00:00Z",
  "filters": { "category": null, "query_type": null },
  "strata": {
    "mode": "auto_quantile",
    "boundaries": [ { "key": "head", "min_freq": 412 }, { "key": "mid", "min_freq": 37 }, { "key": "tail", "min_freq": 0 } ],
    "quota": { "head": 400, "mid": 600, "tail": 900, "unknown": 100 }
  }
}
```

- `boundaries` 记录的是**抽取当时实际生效的数值切点**（自动分位也要落成数值存档），保证审计可复现；
- `library_size` 为抽取时库规模快照；
- PPS 规约：`{ "method": "pps", "size": 2000, "seed": …, "library_size": … }`；
- 简单随机：`{ "method": "random", "size": 2000, "seed": …, "library_size": … }`。

### 5.4 冻结与 fork 语义

- 集合创建后**成员不可变**；name/description 可改（PATCH）；
- 集合仅在没有轮次引用时可 DELETE（否则 409 `set_in_use`）；
- 二期"追加 badcase"= **fork**：`POST /query-sets/:id/fork` 以旧成员 + 新增成员生成新集合（`parent_set_id` 指向旧集合），旧集合不动。轮次永远引用具体集合 id，对比语义因此严格。

## 6. 抽样算法（v1）

统一入口：给定 spec → 产出成员列表（query_id, stratum, inclusion_prob）。所有方法共用 seeded RNG（mulberry32），**相同库状态 + 相同 seed = 相同结果**（库变化后不保证，spec 里的 `library_size` 即为此留痕）。

- **random**：库内（经 filters）无放回等概率抽 n；`inclusion_prob = n / N`。等概率天然覆盖 null 频次 query，无需特殊处理。
- **stratified**：
  - **null 频次政策（已定）**：frequency 为 NULL 的 query **单独成"未知层"**（stratum key 固定为 `unknown`），独立配额、独立入样概率；分位切点只基于**非 null** 频次计算，null 不进入分布（避免高占比 null 扭曲切点）；手动阈值模式同样追加 unknown 层；预览必须明示 null 数量及其去向。`boundaries` 数组不含 unknown（无频次切点），它以 `quota.unknown` 出现；
  - 自动分位：按当前库非 null frequency 分布计算头/腰/尾切点（默认 top 10% / 30% / 60%，比例可调），落成数值边界；
  - 手动阈值：用户直接给 `min_freq` 切点；
  - 配额：用户逐层填数量（v1 只做配额制，不做自动比例分配——预览会显示各层库内数量，用户看着填）；
  - `inclusion_prob = quota_s / population_s`（按层，unknown 层同理）。
- **pps**：无放回 PPS（顺序 Poisson 或系统 PPS，实现细节留给 builder）；`inclusion_prob ≈ min(1, n·f_i / Σf)`；frequency 为 null/0 的 query 概率为 0（不出现在样本中），预览须明示这一点。

**预览（dry-run）**：`POST /projects/:id/query-sets/preview` 入参 spec（**配额可缺省**——向导需要先看各层人口再定配额），返回各层/整体库内命中数、预计抽取数、（pps）零概率 query 数量、（stratified）null 频次 query 数量及其层归属；不落库。创建时服务端按同一函数真抽并落库（预览与创建共用实现，避免两套逻辑漂移）。**创建时配额超人口直接 400 拒绝，不做静默截断**；`library_size` 由服务端在真抽时重盖，不信任客户端回传值。

## 7. API

| 端点 | 角色 | 说明 |
|---|---|---|
| `POST /projects/:id/query-sets/preview` | admin/PM | dry-run，见 §6 |
| `POST /projects/:id/query-sets` | admin/PM | 创建（含真抽样+落库），201 返回集合详情 |
| `GET /projects/:id/query-sets` | admin/PM | 列表：id/name/method/成员数/created_at/被引用轮次数 |
| `GET /projects/:id/query-sets/:sid` | admin/PM | 详情：spec + 成员分页（`?limit&offset`） |
| `PATCH /projects/:id/query-sets/:sid` | admin/PM | 仅 name/description |
| `DELETE /projects/:id/query-sets/:sid` | admin/PM | 无引用才可删 |
| 二期：`POST /projects/:id/query-sets/:sid/fork` | admin/PM | 旧成员+新增（badcase 圈选）生成新集合 |

**轮次创建改动**：`createSchema` 增可选 `query_set_id`；校验同项目、非空（空集 409 `empty_set`）。引用落在 `eval_rounds` 新增的**可空列 `query_set_id`**（镜像 `searchSourceId` 的既有模式；不传的老调用行为逐字节不变）。搜索源轮次：fetch_jobs 只为集合成员创建（替代全库扫描，`rounds.ts:252` 处改为按集合取 query id）；`serializeRound` 在管理视图按 `judging` 同款条件包含模式返回 `query_set: { id, name }`（评分员视图不含，维持双盲）。文件导入轮次忽略该字段。

**规模护栏（已定）**：普通部署**软警告**——纯 UI 层行为，轮次创建向导在集合成员数 >2k 时展示预计 pair 量（成员数 × top_n）警示，服务端不拦截（主设计文档的 ≤2k 是目标负载假设而非产品限制）；**demo 部署（`isDemoMode`）硬拒绝**——引用集合成员数超阈值（默认 2k，builder 可调）时创建轮次返回 409 `demo_round_too_large`，demo 仅承载体验流程，须防止演示环境被超大轮次压垮。

**审计**：`query_set.create / fork / delete` 入 audit_log（沿用现有 auditLog）。

## 8. UI（web 包）

- **入口一：query 库页**新增「抽样建集」按钮 → 向导：① 过滤条件（类目/queryType）→ ② 方法选择（随机/分层/PPS，分层再选自动分位或手动阈值）→ ③ 层配额（实时预览各层库内数量）→ ④ seed（默认随机生成，可改）→ ⑤ 预览结果 → 命名落库；
- **入口二：轮次创建向导**增加「query 集」选择器（默认"全库"，列出集合及成员数）；
- **集合列表/详情页**：方法、规约摘要、成员分页、被哪些轮次引用；
- 二期：指标下钻页（逐 query 榜）增加多选 +「收入 badcase 集」操作（选目标集合 → fork 预览 → 确认）。

## 9. 二期设计（本设计涵盖，实现分期）

### 9.1 badcase 圈选入集

- **信号来源**（metrics 模块已有数据，无需新计算管线）：逐 query 指标榜（低 NDCG/Precision）、版本对比降榜、仲裁推翻记录、重评推翻（`resample_records.overturned=1`）；
- **操作**：下钻页圈选 query → 选目标 badcase 集（或新建）→ fork 语义生成新版本集合；成员写入 `source`（信号类型）、`source_round_id`、`note`；
- **用途**：新版本上线后重跑 badcase 集 = 修复验证；每次发版必跑 = 回归门槛。

### 9.2 定向发现抽样

- 新 method `'targeted'`：以历史轮次（spec 引用 `source_round_ids`）的 per-query 表现为层权重——低 NDCG、高仲裁率、高推翻率的 query 所在层（频次层 × 类目）过采样；
- **前置条件**：项目内至少一个 done 轮次，否则创建入口置灰并说明（冷启动保护）；
- 层权重公式、信号阈值的具体形态在二期实现前再细化（依赖一期集合的真实使用反馈）；存储与入样概率留痕机制与 v1 完全一致，无 schema 变更。

## 10. 留给 builder 的决定

- seeded RNG 具体实现与 PPS 无放回算法选型（满足分布正确即可）；
- 向导与列表页的具体布局、组件拆分；
- 分块插入的 chunk 大小（参照现有模式）；
- spec JSON 的 zod 校验细节；
- 集合成员数上限（建议 ≤5 万，builder 可按 D1 写入耗时实测调整）；demo 部署的轮次规模拒绝阈值（默认 2k）可随演示体验调优。

## 11. 验收要点

- 同一 spec + seed 在库不变时两次创建（预览 vs 正式）结果一致；
- 引用集合的轮次，其 fetch_jobs 恰好覆盖集合成员；
- 不传 `query_set_id` 的老调用行为逐字节不变；
- 被引用集合 DELETE 返回 409；
- stratified 集合中 null 频次 query 只出现在 `unknown` 层，且各层 inclusion_prob 与 spec 配额/人口一致；
- demo 部署下引用超阈值集合创建轮次返回 409，普通部署同请求正常创建；
- 集合成员可回溯：stratum、inclusion_prob、spec 完整存档。
