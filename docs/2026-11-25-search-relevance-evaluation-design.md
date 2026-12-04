# 搜索相关性测评系统 · 设计文档

日期：2026-11-25
状态：待批准
项目代号：RelevanceEvaluation（开源，MIT/Apache-2.0 待定）

---

## 1. 意图与背景

为电商搜索场景提供一个开源的**人工相关性测评平台**。搜索团队普遍面临的问题：离线测评方法论（分级标签、双人标注、仲裁、NDCG）很成熟，但工程化门槛高——每次测评都像一个一次性项目，标注数据散落在 Excel 里无法复用，质控靠自觉，结果不可追溯。本系统把这套工业级流程产品化：

- **判定集资产化**：判定以 (query, product) 为键跨轮次累积，后续轮次自动复用未变质的标签，评测边际成本随轮次递减；
- **质控流程系统化**：双盲双评、专家盲仲裁、黄金题、抽样重评做成系统状态机，一致率/Kappa/翻案率自动产出；
- **全链路可追溯**：任何指标数字可回溯到具体判定、判定人、仲裁记录和商品快照。

### 为什么做

让高质量离线搜索测评从"昂贵的一次性项目"变成"便宜的日常回归"。目标用户是中小电商/搜索团队，他们没有大厂内部平台，通用标注工具（Label Studio 等）又不内置搜索测评工作流。

### 参考实践

- Amazon ESCI（四级标签体系）、Wayfair WANDS（可复用判定集）、eBay/Walmart/KuaiSearch 的人工测评工程实践、Google 搜索质量评估指南。

---

## 2. 目标 / 非目标 / 反目标

### 目标（Goals）

1. 双盲双评 + 专家盲仲裁的完整判定工作流；
2. 增量测评：跨轮次标签复用 + 商品关键信息变更触发的失效检测；
3. 抽样重评 + 黄金题质检（准入考试与任务内混入）；
4. 多种搜索系统接入：REST API 连接器（可配置映射）+ 文件导入；
5. LLM 评分员（轮次级可选模式，多 provider/多模型），带按模型的黄金题校准与对比报表；
6. 标注员/仲裁员绩效报表；
7. 多租户数据模型（单代码库支持单实例多租户）；
8. 轮次指标报表：NDCG@k、Precision@k、MRR，版本对比，成本节省量化；
9. Cloudflare 原生部署，一条命令上线（`wrangler deploy`）。

**v1.0.0 范围限定**：只做开源自部署版。体验版（官方托管的多租户 SaaS）不在 v1.0.0 内——数据模型保留多租户结构，但体验版特有的邮件服务、超管控制台、配额/套餐只做接口预留，不实现。

### 非目标（Non-goals，本版不做）

- 体验版托管服务特有功能：邮件发信（密码重置邮件）、超管控制台、租户配额/套餐计费；
- Side-by-side 双引擎对比评测模式；
- 在线 A/B 测试、行为日志埋点分析（离线测评之外）；
- 标注薪酬结算（绩效只做数据报表，不做计件工资）；
- 外部 IAM/SSO/LDAP 集成（自建账号体系）；
- 移动端适配（桌面 Web 优先，标注台不做响应式）。

### 反目标（Anti-goals，出现即失败）

- 判定数据无法导出或被平台锁死——数据属于用户，必须可全量导出；
- 双盲被轻易绕过（标注员能看到他人判分）；
- 指标数字无法回溯到判定明细；
- 新用户 30 分钟内部署不起来。

---

## 3. 约束

- **平台**：Cloudflare（Workers + D1 + Queues + KV + R2 + Cron Triggers + Static Assets）。体验版直接部署在 Cloudflare，开源交付形态相同。
- **D1 能力边界**：单库 10GB、写入单点、无行锁。判定/派单一致性用条件更新（`UPDATE ... WHERE status=...`）实现。
- **规模假设（v1.0.0 目标负载）**：面向小团队——单轮次约 ≤2k query × Top-20（≈4 万 pair），商品快照累计 ≤50 万行，同时在线标注员 ≤50 人，判定总量 ≤数百万行。此负载下单 D1 库足够，**不做分库设计**；超出该规模是明确的非目标。
- **Worker 限制**：CPU 时长受限，长任务（搜索源抓取、LLM 批量标注、指标计算）必须走 Queues 异步消费。
- **锁定控制**：业务代码不直接依赖 CF API，数据访问经 Drizzle ORM 抽象层，队列/存储经适配接口，保留迁移到 Node + Postgres 的后门。

---

## 4. 方案权衡（Approaches）

### 4.1 整体架构

考虑过三种形态：

| 方案 | 取舍 |
|---|---|
| **A. Cloudflare 全栈单体（选定）** | Workers + Hono + D1 + Queues。部署门槛最低（wrangler deploy / Deploy to Cloudflare 按钮），免费额度覆盖试用；代价是 D1 能力边界和一定的平台锁定 |
| B. 传统容器方案（FastAPI + Postgres + Celery） | 能力上限高、无锁定；部署门槛高，与"Cloudflare 体验版"目标冲突 |
| C. CLI 优先 + 轻量 Web | 工程优雅但标注/仲裁工作流离不开完整 UI，等于做两套 |

选 A。用户已明确 Cloudflare 方向。锁定通过适配层缓解：Hono 与 Drizzle 均跨平台，CF 专有 API（Queues/KV/R2/D1 binding）只出现在边缘适配层。

### 4.2 评分体系

采用 **0-3 四级**（参考 KuaiSearch/eBay，比 Amazon ESCI 四级更贴合中文电商标注习惯）：

| 分 | 含义 | 示例（query：蓝牙耳机） |
|---|---|---|
| 3 | 完全满足意图 | 蓝牙耳机 |
| 2 | 部分满足：类目正确但违反关键约束（品牌/型号/规格） | 有线耳机 |
| 1 | 弱相关：相关类目但难以满足意图 | 耳机保护套 |
| 0 | 不相关 | 手机壳 |

评分体系在项目级可配置（档位数 2-5、各档名称与定义），0-3 为默认。指标计算按项目配置取档位。

### 4.3 搜索系统接入

考虑过：(a) 内置各家搜索引擎适配器；(b) 通用 REST 连接器 + 字段映射。**选 (b)**，同时保留文件导入兜底：

- SearchSource 配置：endpoint、认证（Header/Query token）、请求模板（query/页码参数映射）、响应映射（JSONPath 提取商品数组及各字段）；
- 内置预置模板：通用 REST、Elasticsearch/OpenSearch、Solr；
- 创建评测轮次时，系统对 query 集逐条调用搜索源，抓取 Top-N（N 项目可配，默认 20）并落库为商品快照；调用走 Queues 异步执行；
- 文件导入（CSV/JSONL）走 R2 暂存 + 队列解析，与 API 接入产出同构的数据。

### 4.4 LLM 评分员定位

**LLM 作为正式评分员（Agent），目标是降低人工标注成本**。项目下可挂多个 LLM 配置（各自独立 provider/endpoint/model/api_key/prompt 模板），每个配置视为一名评分员；pair 的"两票制"不变，票的来源可以是人或 LLM。轮次级四模式信任阶梯：`human`（双人，默认）、`human_llm`（1 人 + 1 LLM，省 50% 人力）、`llm_panel`（2 个不同 LLM，一致零人力、分歧进人工盲仲裁）、`llm_cascade`（便宜主力模型全量初评，强兜底模型按置信度/重点类目/审计流触发复评，单票零人工、双票分歧进仲裁；置信度触发以校准 ECE 门禁为前提，未达标自动禁用）。默认 human——对开源用户，纯人工模式是最小信任门槛；LLM 质量需要用本系统自身的黄金题校准（按配置逐模型考核）与实战仲裁推翻数据证明后才能成为主力，校准与仲裁数据支撑"选取最优模型"的决策。Provider 抽象：OpenAI 兼容协议（覆盖国内外主流）+ Cloudflare Workers AI（零配置内置选项）。prompt 模板版本化留痕。

---

## 5. 角色与多租户

```
平台（部署实例）
└── Tenant（租户 = 一家使用方）
    ├── User（用户，角色：tenant_admin / project_manager / rater / arbitrator）
    └── Project（项目 = 一条业务线/搜索场景）
        ├── 评分体系配置、商品指纹字段配置、派单参数、抽样比例
        ├── SearchSource（可多个）
        ├── LLMConfig（可多个：provider + 模型 + api_key + prompt 模板版本，每个 = 一名 LLM 评分员）
        ├── GoldenTask（黄金题库）
        ├── Query / QuerySet
        ├── ProductSnapshot
        ├── GoldLabel（权威标签库，跨轮次累积）
        └── EvalRound（评测轮次）
```

- 行级租户隔离：所有业务表带 `tenant_id`，每个请求经中间件解析租户上下文，查询强制带租户条件。v1.0.0 自部署默认单租户（首个注册租户即唯一租户）；多租户能力保留在数据模型与中间件层，为后续体验版留口。
- **注册与引导模型**：自部署版采用安全默认——**首个注册用户自动成为租户管理员（tenant_admin），此后公开注册关闭**，后续用户由管理员在系统内邀请（生成邀请链接/初始密码）。不依赖邮件服务：密码重置由管理员在控制台重置或经 CLI 完成。
- 认证：邮箱 + 密码（argon2id 哈希），session 存 KV（7 天滑动过期）。

---

## 6. 核心业务流程

### 6.1 判定状态机

```
Pair（query × product，某轮次内带排名位置）
  │
  ├─ 命中复用（指纹未变且有权威标签）──→ reused（定稿，来源=复用）
  │
  └─ pending ──按轮次模式凑票──► 两票齐后：
        ├─ 一致 ──► finalized（来源=双评一致 human / 人机一致 human_llm / 双机一致 llm）
        └─ 分歧 ──► arbitration ──► finalized（来源=仲裁，记录仲裁人/理由/被推翻了谁）

票的来源由轮次模式决定（§4.4）：human=2 人；human_llm=1 LLM + 1 人；
llm_panel=2 LLM。LLM 票由 llm-annotate 队列异步产生；人类票走双盲派单。
LLM 故障的 pair 可降级为双人（human_votes_required=2）防死锁。
```

- **双盲**：标注员只见自己的任务；同一 Pair 两名标注员互不知晓对方判分；同一 Pair 不派给同一人两次；同一人同一轮次内不自评自仲。**人机混合同样成立**：人类评分员看不到 LLM 的票，仲裁界面对人/机的票一律匿名（"判定 A / 判定 B"）。
- **盲仲裁**：仲裁界面展示两个判分和理由，但匿名（"判定 A / 判定 B"）。
- **定稿即写 GoldLabel**（或更新其版本），所有指标从 GoldLabel 计算。

### 6.2 增量复用与失效检测

- **商品指纹**：项目级配置参与字段（默认：标题、类目、主图 URL、价格），快照入库时计算 SHA-256 指纹。
- 新轮次导入商品快照时逐 pair 比对：
  - 有权威标签 且 指纹未变 → 自动复用（Judgment 来源=reused，关联原 GoldLabel 版本）；
  - 有权威标签 且 指纹变化 → 进**失效确认队列**，项目经理批量决策：重评（进待派发）或仍复用（记录人工豁免理由）；
  - 无权威标签 → 新评。
- 商品下架（未出现在本轮结果）不销毁旧标签，仅在本轮指标中缺席。
- 每个 EvalRound 冻结其商品快照集合与判定结果，历史指标永远可复算。

### 6.3 质控三层

1. **黄金题**（测准度）：
   - 项目级题库，由专家从定稿判定中挑选边界清晰、各分数档均衡的题，带标准答案+出题理由；标注员不可见；记录每题使用次数防记忆；
   - **准入考试**：新标注员完成考试卷（默认 30 题），准确率 ≥ 阈值（默认 85%，项目可配）方可进派单池；可补考，记录留痕；
   - **任务内混入**：派单时按比例（默认 5%）插入黄金题，标注员无法区分；
   - **熔断**：连续错 2 题或近 20 题准确率 < 70%（均可配）→ 干预动作可配：仅告警项目经理 / 自动暂停派单。
2. **双人一致率 + Cohen's Kappa**（测稳度）：批次进行中实时计算，Kappa < 0.6（可配）告警，提示修订标注手册。
3. **抽样重评**（事后兜底）：批次定稿后按比例（默认 10%）抽样，派给未参与该 pair 初评与仲裁的人重评；产出翻案率（重评结果 ≠ 原权威标签的比例），翻案的 pair 回流仲裁队列终裁。
- 黄金题库同时作为 **LLM 校准集**：同一基准考人也考模型，按 LLM 配置逐模型考核（准确率 + 错题明细），支撑"选取最优模型 / LLM 能否升级为主力"的决策。

### 6.4 绩效

- 标注员：完成量、日均产量、双人一致率、被仲裁推翻率、重评翻案率、黄金题准确率；
- 仲裁员：仲裁量、维持率（仲裁结果与后续重评的一致程度）；
- 排行榜 + 明细，时间范围/批次筛选，CSV 导出。

### 6.5 指标与报表

- 轮次级：NDCG@5/10/20（默认增益 2^rel−1，可配线性增益）、Precision@k、MRR；支持 query 频次加权与类目/query 类型下钻；
- 版本对比：两轮次并排，逐 query 指标升降榜（bad case 定位）；
- 覆盖率报表：本轮判定中 复用 / 双评一致 / 人机一致 / 双机一致 / 仲裁 的占比——量化 LLM 节省的标注成本；
- 全部指标可从判定明细复算，界面支持从指标数字钻取到判定记录。

---

## 7. 数据模型（核心表）

| 表 | 关键字段 | 说明 |
|---|---|---|
| tenants | id, name, plan, created_at | |
| users | id, tenant_id, email, password_hash, name, status | |
| memberships / roles | user_id, tenant_id, role, project_id? | 角色可挂租户级或项目级 |
| projects | id, tenant_id, name, grading_config(json), fingerprint_fields(json), dispatch_config(json), qc_config(json) | |
| search_sources | id, project_id, name, type, endpoint, auth_config(json), request_tpl(json), response_map(json) | |
| llm_configs | id, project_id, name, provider, endpoint, model, api_key(加密), enabled, prompt_template, prompt_version | 每项目可多个；每个配置 = 一名 LLM 评分员 |
| queries | id, project_id, text, category, query_type, frequency, hash | hash 用于去重 |
| product_snapshots | id, project_id, product_id, title, category, image_url, price, attrs(json), fingerprint, captured_at, round_id? | 商品快照 |
| gold_labels | id, project_id, query_id, product_id, grade, version, source, active, superseded_by?, updated_at | 权威标签；变更产生新版本，旧版本留痕 |
| eval_rounds | id, project_id, name, search_source_id, status(draft/collecting/rating/arbitrating/resampling/done), config(json：含判定模式 human/human_llm/llm_panel 与所选 llm_config_ids), created_at | |
| pairs | id, round_id, query_id, product_id, snapshot_id, rank, status, reuse_flag, human_votes_required | human_votes_required 默认 2，human_llm 模式为 1，LLM 故障降级回升 2 |
| assignments | id, pair_id, user_id, kind(initial/resample/exam/golden), seq, status(assigned/submitted/expired), assigned_at, submitted_at | 派单；唯一约束防同人同 pair 重复 |
| judgments | id, pair_id, assignment_id?, source(human/llm/reused/arbitration/resample), grade, reason, judge_id?, llm_config_id?, created_at | 判定明细；llm 票经 llm_config_id 溯源模型 |
| arbitrations | id, pair_id, arbitrator_id, grade, reason, overruled_assignment_ids(json), created_at | |
| golden_tasks | id, project_id, query_id, product_id, grade, rationale, use_count, active | |
| golden_results | id, golden_task_id, user_id, assignment_id, grade, correct, context(exam/in_task), created_at | |
| resample_records | id, round_id, pair_id, original_grade, regrade, overturned, created_at | |
| metric_reports | id, round_id, scope, metrics(json), computed_at | |
| audit_logs | id, tenant_id, user_id, action, entity, entity_id, detail(json), created_at | |
| import_files | id, project_id, r2_key, kind, status | 文件导入暂存 |

索引要点：`(project_id, query_id, product_id)` 于 gold_labels 唯一；assignments `(pair_id, user_id)` 唯一；pairs `(round_id, query_id)`。

---

## 8. API 概要（Hono，REST）

- `/api/auth/*`：login / logout / me
- `/api/projects/:id/...`：配置、成员、黄金题库、搜索源、LLM 配置（CRUD）
- `/api/rounds`：创建轮次（选 query 集 + 搜索源或上传结果文件）→ 触发抓取/解析（入队）
- `/api/rounds/:id/progress`：状态机进度（收集/双评/仲裁/重评各阶段计数）
- `/api/tasks/next`：标注员取下一任务（服务端派单，防自选）
- `/api/tasks/:id/submit`：提交判分（含黄金题透明判分）
- `/api/arbitration/next|submit`：仲裁队列
- `/api/labels/export`、`/api/rounds/:id/metrics`、`/api/rounds/:a/compare/:b`
- `/api/performance/*`
- `/api/export/project`：项目全量导出（见下）；
- 对外开放 API（API token 鉴权）：推送商品/结果、拉取权威标签与指标——便于用户把测评接进自己的 CI 回归流程。

**全量导出（反目标 #1 的验收标准）**：以项目为单位导出完整数据包——商品快照、queries、pairs、assignments、judgments、arbitrations、黄金题与作答、gold_labels（含历史版本）、审计日志，JSONL 每实体一文件，打包为单个 archive；小数据量同步生成，大数据量经 Queues + R2 异步生成后给下载链接。另提供权威标签 CSV 便捷导出。

---

## 9. 前端（Vue 3 + Element Plus）

构建产物由 Worker 静态托管。**语言：中文优先，自 M1 起接入 vue-i18n，所有界面字符串走语言包不硬编码**；英文翻译作为后续社区贡献项，不在 v1.0.0 交付范围内。主要界面：

1. **标注台**（rater）：任务流式呈现，单屏一个 pair——query 意图区 + 商品卡片（图/标题/类目/属性/价格）+ 0-3 判分 + 理由（2 分以下必填）；键盘快捷键；不显示任何他人信息；
2. **仲裁台**（arbitrator）：pair + 匿名双判分对比 + 裁决；
3. **项目管理台**：轮次创建向导（选 query 集 → 选搜索源/上传 → 复用预览：预计复用 X 条、失效 Y 条、新评 Z 条 → 启动）、失效确认队列、进度看板、黄金题库管理、质控告警；
4. **报表**：指标、版本对比、覆盖率、绩效；
5. **租户/系统管理**。

---

## 10. Cloudflare 资源清单

| 资源 | 用途 |
|---|---|
| Workers（Hono） | API + 前端静态资源托管 |
| D1 + Drizzle ORM | 全部业务数据；迁移经 drizzle-kit + wrangler |
| Queues | `search-fetch`（搜索源抓取）、`llm-annotate`（批量预标注）、`metrics`（指标计算）、`import-parse`（文件解析）。消费者做幂等处理 |
| KV | session |
| R2 | 导入文件暂存 |
| Cron Triggers | 每小时：一致性/Kappa 告警检查、熔断检查；每日：绩效快照 |
| Workers AI（可选） | 内置 LLM provider |

---

## 11. 安全与隐私

- 密码 argon2id；session 随机 256-bit token 存 KV；
- **第三方凭证加密**：搜索源认证配置、LLM API Key 等敏感配置以 AES-256-GCM 加密后落库，主密钥存 Worker secret（`wrangler secret put`），密钥不落代码库与 D1；界面回显脱敏；
- 所有查询经租户中间件强制隔离；标注员路由只能读自己的 assignment；
- API token（对外开放 API）按项目发放，可吊销；
- 审计日志覆盖：判定提交、仲裁、复用豁免、黄金题熔断、配置变更、导出操作。

---

## 12. 实施里程碑

| 里程碑 | 内容 | 出口标准 |
|---|---|---|
| M1 骨架 | Monorepo（worker + web）、D1 schema、认证、租户/项目/用户 CRUD、部署流水线 | wrangler deploy 后注册登录可用 |
| M2 判定核心 | 商品/query 导入、轮次创建（文件导入先行）、双盲派单状态机、仲裁、GoldLabel | 走完一轮完整双评+仲裁 |
| M3 增量复用 | 指纹、复用、失效确认队列、轮次冻结 | 第二轮复用率正确、失效可检出 |
| M4 质控 | 黄金题（考试+混入+熔断）、Kappa 实时计算、抽样重评 | 三层质控指标在报表可见 |
| M5 报表 | NDCG/Precision/MRR、版本对比、覆盖率、判定钻取 | 指标可回溯到判定明细 |
| M6 搜索接入 | REST 连接器 + 预置模板 + 队列抓取 | 配置模板后创建轮次自动抓结果 |
| M7 LLM 评分员 | 多 LLM 配置 + provider 抽象、human_llm/llm_panel 判定模式、按模型黄金题校准、覆盖率报表 | llm 模式全流程可用、模型可对比选型 |
| M8 绩效 + 打磨 | 绩效报表、审计、全量导出、开源文档（README/部署/接入指南） | 发布 v1.0.0（开源自部署版） |

---

## 13. 已定的关键决定（供审阅）

1. 评分体系默认 0-3 四级，项目级可配 2-5 档；
2. 搜索接入走通用 REST 连接器 + 字段映射，不为单一引擎写死适配器；文件导入兜底；
3. LLM 作为评分员降低人力成本：轮次默认 human 双人模式，human_llm/llm_panel/llm_cascade 可选；provider = OpenAI 兼容 + Workers AI；cascade 以便宜主力全量初评 + 强兜底按需复评省 token，置信度触发须经黄金题校准 ECE 门禁；
4. Cloudflare 全栈，平台锁定经适配层控制在边缘；不用 Durable Objects；
5. 多租户行级隔离，体验版多租户 / 自部署默认单租户同一套代码；
6. 仲裁为盲仲裁（判定人匿名）；
7. 抽样重评翻案的 pair 回流仲裁终裁；
8. 自建认证，不依赖邮件服务：首个注册用户成为租户管理员，之后关闭公开注册改为邀请制；密码重置走管理员/CLI；
9. v1.0.0 只做开源自部署版，体验版特有功能（邮件、超管台、配额）只做接口预留；
10. 全量导出 = 项目级完整数据包（JSONL archive），标签另供 CSV；
11. 敏感凭证 AES-256-GCM 加密落库，主密钥存 Worker secret；
12. 目标规模为小团队（单 D1 库，不分库）；
13. 前端中文优先，M1 起接 vue-i18n，英文留社区贡献。

## 14. 留给实施者的空间

- 具体 UI 布局与交互细节（标注台快捷键方案等）；
- 英文语言包的具体翻译；
- prompt 模板的具体措辞与 few-shot 示例；
- 队列消费的批量大小与退避参数；
- 开源许可证选择、README 与文档站形态；
- 未来体验版的邮件 provider 选型与配额设计（v1.0.0 后）。
