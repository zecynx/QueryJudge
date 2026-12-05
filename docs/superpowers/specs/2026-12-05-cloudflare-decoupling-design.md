# QueryJudge 平台解耦设计：Cloudflare 降为部署选项之一

日期：2026-12-05
状态：已与项目所有者确认方向，待 builder 审查后定稿

## 1. 意图与背景

QueryJudge 是一个查询相关性评估工具（查询集管理、query-doc pair、人工标注、LLM 评分、校准与报告）。过往实现把整个后端构建在 Cloudflare Workers 之上（D1 + KV + Queues + Cron + Workers AI），但项目所有者的本意只是**把 Demo 托管在 Cloudflare**。开源之后，目标用户（公司搜索负责人及其团队）需要：

- 部署在自己的基础设施上（数据敏感：真实查询、文档、评分结果不出内网）
- 选择更好的数据库，支撑更多查询集和 pair
- 用更好的机器提高 AI 评分并发
- 在 CI 里跑回归评估（改排序模型 → 自动评分 → 对比基线）

因此架构需要平台中立化：**核心代码零 Cloudflare 依赖，Cloudflare 只是若干部署 target 之一（且只服务官方 Demo）**。

## 2. 目标 / 非目标 / 反目标

### 目标

- 核心包（领域逻辑 + HTTP API）不 import 任何 `@cloudflare/*`，可在普通 Node.js 运行
- 自部署主交付物：单容器 Docker 镜像，内嵌 SQLite 开箱即用；配置指向外部数据库的扩展路径不被堵死
- REST API 是唯一功能真源，版本化；CLI 和 MCP 是一等产品面，均基于同一个类型化 api-client
- 评分并发度可通过配置调节（如 `SCORING_CONCURRENCY`），瓶颈让位于 LLM API rate limit 而非平台
- 全过程官方 Demo（Cloudflare 部署）保持可部署、CI 常绿

### 非目标（本期不做）

- 多进程/分布式评分 worker 集群（评估是脉冲式负载，进程内执行器 + 并发配置足够）
- Kubernetes / Helm 等编排交付物
- Postgres 方言支持（见 §7：本期只立约束不实施，作为后续独立项目）
- 前端（packages/web）功能改动
- SSO/LDAP 等企业身份集成

### 反目标（出现了就算失败）

- 核心包里出现 Cloudflare 类型或条件分支（`if (isCloudflare)`）
- CLI / MCP / Web 绕过 HTTP 直接 import core
- 拆分后 worker 仍是"主产品"、Node 部署是二等公民（文档、镜像、发布流必须体现 Node 自部署是一等路径）
- 开源用户 clone 下来必须先认识 wrangler 才能跑起来

## 3. 约束

- pnpm monorepo 已存在（`packages/*`），保持 monorepo
- Hono 4 + drizzle-orm 已在使用且本身可移植，沿用
- 现有 24 个路由模块、17 个 SQLite 迁移、基于 miniflare 的测试套件——迁移过程不能一次性停摆重写
- 已有评分设计依赖"作业行持久化 + 至少一次投递"（`fetch_jobs` / `llm_jobs` 表承担重试与去重状态），此设计保留，Node 端执行器复用同一张表
- 已发布 npm 包 `@queryjudge/mcp`，继续维护并随本期改为 MIT 许可（见 §5 许可策略）
- argon2 哈希跨实现兼容（同算法 argon2id、同参数），以固定参数的跨实现验证单元测试保证——防御性约束；**不构建 D1→SQLite 数据迁移工具**（Cloudflare 上仅有每日重播种的官方 Demo，无存量自部署用户）

## 4. 方案权衡（已选定 A）

### 方案 A：端口-适配器，原地拆包 ✅ 已选定

在 core 中定义端口接口（Database/事务、SessionStore、JobQueue、Scheduler、PasswordHasher、静态资源、运行时配置），Cloudflare 与 Node 各自实现适配器。monorepo 内拆包。

- 优点：`createDb(c.env)` 虽约 30 处调用点但只有一个工厂，改造是可控机械工作；领域逻辑（judging/llm 的纯函数部分）本就零依赖；demo 全程不断线
- 代价：需先还三笔技术债（见 §6）

### 方案 B：另起炉灶（绞杀者模式） ❌

新搭 Node-first 应用，worker 保持现状直至功能对齐。

- 否决理由：24 个路由模块双份维护必然漂移；核心评分逻辑本可直接搬移，重写无收益

### 方案 C：不拆包，仅抽象 ❌

一个包同时出 Worker 与 Node 入口。

- 否决理由：仓库观感与发布物仍然 Cloudflare 中心（wrangler.toml、workers-types 混在依赖里），npm 发布与 Docker 镜像无法干净切分，违背"Cloudflare 只是选项之一"的目标

## 5. 目标结构

```
packages/
  core/         private   领域逻辑 + Hono 路由 + 端口定义 + drizzle schema/迁移
                          零 Cloudflare 依赖；不发布 npm，但按可发布标准维护
  server/       private   Node 适配器：@hono/node-server + better-sqlite3
                          + 进程内任务执行器 + 调度器 + 静态文件服务
                          → 产出 Docker 镜像（自部署主交付物）
  worker/       private   Cloudflare 适配器：D1/KV/Queues/Cron/Workers AI 入口
                          只服务官方 Demo
  web/          private   Vue SPA（不动，仅构建产物被 server/worker 分别服务）
  api-client/   发布 npm  类型化 REST 客户端（纯 fetch，零运行时依赖）
                          REST API 类型的唯一来源
  cli/          发布 npm  基于 api-client；面向脚本与 CI
  mcp/          发布 npm  基于 api-client（改造现有 @queryjudge/mcp）
```

### 产品面边界（已确认：REST API 与 CLI 是正式产品面）

| 产品面 | 角色 | 典型场景 |
|---|---|---|
| REST API | 功能真源，版本化（`/v1/`）；token 认证可完成全部评估域操作（token 管理本身维持仅会话可操作的安全不变式，见 §6.4） | 一切集成 |
| CLI | 薄客户端，确定性脚本 | CI 回归（发起评分 → 等待 → 导出 → 回归则非零退出）、批量导入导出 |
| MCP | 薄客户端，Agent 会话 | agent 辅助建黄金集、解读报告 |
| Web UI | 交互式人工工作台 | 建查询集、人工标注、看报告、管理配置 |

**铁律：CLI / MCP 只许通过 api-client 访问功能；Web 只许通过 HTTP（本期不迁入 api-client，列为后续独立事项）。任何客户端一律禁止 import core。** 守住这条，core 将来是否发布 npm 都自由。

**版本化与兼容**：P4 起 `/v1/*` 为正式路径，现有 `/api/*` 保留为兼容别名；api-client 与 Web 使用 `/v1`；已发布的 MCP 继续走 `/api` 不受影响；别名是否移除留待 v2 再议，不做硬切（硬切会同时打断 demo 自己的 SPA 与现存客户端）。

**许可策略**：`core` / `server` / `worker` 维持 AGPL-3.0；`api-client` / `cli` 以 MIT 发布；`@queryjudge/mcp` 从 AGPL 变更为 MIT 重新发布。客户端是面向用户公司 CI 与内部工具的集成面，copyleft 会构成真实的采用障碍。

## 6. 端口清单与技术债处理

耦合点（经全面排查确认无 R2 / Durable Objects / request.cf）及其处理：

### 6.1 Database 与事务（技术债一）

- 现状：`drizzle-orm/d1` 驱动；约 30 处 `createDb(c.env)`；`db.batch()` 被当伪事务用在约 10 处（auth/members/projects/judgments/rounds/invalidations/arbitration/demo seed）
- 处理：
  - core 定义 `createApp(deps)` 工厂，路由经依赖注入拿 db，不再碰 `c.env`
  - 引入 `unitOfWork(db, fn)` 帮助函数：Node 驱动（better-sqlite3）映射到 `db.transaction()`；D1 适配器映射到 `db.batch()`。语义差异（D1 无交互式事务）在适配器层消化，core 只认 `unitOfWork`
  - 全部 `db.batch` 调用点改走 `unitOfWork`

### 6.2 SQLite 方言外泄（技术债二）

- 现状：约 7 个文件有原生 SQL（复杂 upsert / 任务认领）；schema 默认值用 `unixepoch()`
- 处理：
  - 时间戳统一改为整型秒，由 drizzle 层生成（`$defaultFn`），消除 `unixepoch()`
  - 原生 SQL 收拢到 core 内一个 `db/dialect` 小模块，是唯一允许出现方言 SQL 的地方；Postgres 项目启动时只需重写这一个模块
  - 迁移文件（17 个纯 SQLite SQL）留在 core；Node 端启动时用同一套文件自动执行（drizzle migrator），CF 端继续 `wrangler d1 migrations apply`

### 6.3 PasswordHasher（技术债三）

- 现状：`argon2-wasm-edge` 直接 import `.wasm`（Workers/打包器约定，Node 下不可直接用）
- 处理：core 定义 `PasswordHasher { hash, verify }` 端口；CF 适配器维持现状；Node 适配器从磁盘加载同一 wasm（或换 Node 原生 argon2 实现）。**硬性要求：argon2id 参数与现有实现一致，跨实现哈希验证以固定参数单元测试为准入**（数据迁移工具不在范围内，见 §3）

### 6.4 SessionStore

- 现状：`auth/session.ts` 直接操作 `KVNamespace`，且内嵌"KV 每 key 每秒只能写一次，最多每小时续期"的 KV 特有绕路
- 处理：core 定义最小端口 `{ get(key), put(key, value, ttlSeconds), delete(key) }`；"每小时最多续期一次"的节流逻辑移入 CF KV 适配器；Node 适配器用 SQLite 表实现，读取时惰性判过期
- 安全不变式保留：`requireSession` 现有语义不变——API token 不能管理其他 API token（`/api/tokens` 路由要求会话）。CI 场景在 Web UI 一次性创建 token 放入 CI secrets，不提供编程式 token 开通

### 6.5 JobQueue 与 Scheduler

- 现状：两个 Queues（`SEARCH_FETCH`、`LLM_ANNOTATE`，batch ≤10，重试 3 次）+ cron（每小时恢复任务、demo 每日重播种）；消费者已是结构化类型（不依赖 workers-types），是现成的好接缝
- 处理：
  - core 定义 `JobQueue { send(body) }`（按队列各一个实例）与 `Scheduler { schedule(cron-ish, handler) }` 端口
  - Node 适配器：进程内执行器，并发度可配置（`SCORING_CONCURRENCY`，默认保守值），复用现有 `fetch_jobs`/`llm_jobs` 表做认领与重试，保持至少一次语义；cron 用简单定时器实现
  - CF 适配器：维持 Queues + Cron Triggers
  - 队列绑定缺失时的降级行为（warn + 返回 0 / 503）保留在 core，语义不变

### 6.6 LLM Provider

- 现状：`openai_compatible`（纯 fetch，可移植）与 `workers_ai`（`Ai` binding）两档，配置级切换已存在
- 处理：`workers_ai` provider 实现移入 worker 适配器；core 只保留 provider 接口与 openai_compatible 实现。Node 自部署用户用 openai_compatible（可指任何兼容端点，含本地 vLLM/Ollama）

### 6.7 静态资源与运行时配置

- 现状：前端由 Workers Static Assets 服务（SPA fallback）；`Env` 接口全部由 workers-types 构成
- 处理：server 用 `@hono/node-server/serve-static` 服务 `web/dist`，含 SPA fallback；core 定义平台无关的 `CoreConfig`（MASTER_KEY、CREDENTIAL_KEY、DEMO_MODE 等原 Env 字段的净化版），由各适配器从 env/secret 装配

### 6.8 测试基建

- 现状：整个后端测试跑在 `@cloudflare/vitest-pool-workers`（miniflare）里
- 处理：core 测试改为普通 vitest + better-sqlite3（真实执行同一套迁移）；worker 包只保留一小套适配层 miniflare 测试；web/mcp 测试不动

## 7. Postgres 预留约束（本期不实施）

为后续 Postgres 方言项目扫清障碍，本期起即生效的编码规则：

- 禁止新增 `db.batch`，一律 `unitOfWork`
- 禁止在 `db/dialect` 模块之外写原生 SQL
- 禁止新增 SQLite 专属函数（`unixepoch()`、`RANDOM()` 等），时间戳一律应用层生成
- schema 字段类型选择避免 SQLite-only 假设

## 8. 分期

每期结束 demo 可部署、CI 常绿。

- **P1 端口抽离（包内重构，无行为变化）**：在现有 worker 包内引入全部端口与 `createApp(deps)`，还清三笔技术债；现有 miniflare 测试保持绿
- **P2 拆包**：建立 packages/core 并迁入；worker 变为薄适配器；测试基建拆分
- **P3 Node server + Docker**：packages/server（better-sqlite3、进程内执行器、调度器、静态服务）；根级多阶段 Dockerfile（构建 web → 运行时 node LTS，SQLite 数据卷 `/data`）；README 重写（Docker 一行起为首要路径，Cloudflare 仅"官方 Demo"章节）
- **P4 api-client + CLI + MCP 改造 + 发布流**：路由双挂载 `/v1`（正式）+ `/api`（兼容别名）；新建 api-client（API 类型唯一来源）；新建 cli（MVP：token 配置、发起评分轮、等待完成、导出 JSON/CSV、与基线对比并按回归给退出码）；mcp 改为基于 api-client；CI 增加三个客户端包的 npm 发布（MIT，含 mcp 许可变更）与 Docker 镜像构建/推送（tag 触发）
- **P5 Postgres 方言**：独立项目，另行立项

## 9. 风险

- **unitOfWork 语义差**：D1 batch 与真实事务在失败语义上有差（batch 全成或全败但无交错读取保护）。缓解：P1 阶段对现有 10 处调用点逐一核对隔离需求，必要时调整写法
- **Node 执行器与 D1 消费语义差**：进程内执行器崩溃恢复依赖作业表认领逻辑的幂等性。现有设计已是至少一次 + 作业行去重，风险低，但需在 P3 用崩溃注入测试验证
- **argon2 参数漂移**：Node 适配器实现时以固定参数的跨实现哈希验证单元测试为准入
- **重构期漂移**：P1/P2 期间新功能开发需遵守新边界，CI 加一条 import 边界检查（core 不得出现 `@cloudflare/*`）

## 10. 留给实现者的决定

- 端口接口的具体命名与签名
- Node 进程内执行器的实现细节（轮询间隔、退避策略）
- api-client 的类型策略（手写类型 vs 从 zod schema 生成）
- CLI 的完整命令面与交互细节（MVP 范围见 P4）
- Docker 基础镜像与镜像名、发布 registry
- server 是否额外以 npm bin 形式分发（`npx` 启动）
