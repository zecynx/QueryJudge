# Changelog

本项目的所有重要变更都记录在此文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### 演示数据

- Demo 重做为 Landing 的耳机案例：10 条查询 × Top 10 = 100 对/轮，六轮共用「耳机类目 · 核心查询集」，覆盖人工双盲基线 → AI + 人 → AI 双评 → AI 级联 → 级联回归 → 下一版召回草稿
- 复用与级联口径全部由真实数据计算：R2 70 / R3 80 / R4 30 / R5 40 / R6 95 对自动复用；R4 49 单票 / 21 升级（49% Token 节省），R5 42 单票 / 18 升级（42% Token 节省）
- 质量证据：2 个已校准 AI 评分员、20 题黄金库、30 次任务内黄金题（29 对）、R4 审计重评含 1 次翻案并仲裁为 v2、R5 4 个待提交审计重评任务
- R6 以 `draft` 收尾，5 条失效快照带逐字段 diff 与 R5 上一版标签，可 `reuse` / `rejudge` 后启动

### 运行台

- 焦点优先级改为活动轮次（评定 / 仲裁 / 抓取中）→ 最近草稿 → 最近完成；最新草稿不再抢走运行焦点
- 新增「最近草稿」卡：显示已定稿 / 失效数并直达轮次详情的质量页与失效确认队列（仅管理者可见）
- 首屏健康卡、深入分析质量卡与轮次详情 QC 卡按轮次模式切换一致率与 Kappa：级联第二票、人工 / 人机人工双评、AI 双评 AI 双评；样本不足如实显示
- 运行台把焦点轮次、健康信号与焦点明细收进同一模块；最近草稿、最近轮次、AI 评分员各自独立，最近轮次与 AI 评分员改为独立折叠区
- 轮次详情支持 `?tab=quality|metrics|routing` 深链，越权角色自动回落概览

## [2.6.0] - 2026-12-06

### Postgres（可选）

- Node 自部署新增 Postgres 17 方言：设置 `DATABASE_URL` 即由同一镜像改连 PG（入口脚本选 `server-pg.mjs`）；未设置时仍是 SQLite 文件，默认行为不变
- core 新增 `packages/core/dialect/pg/` 覆盖层（schema / schema-judging / schema-query-sets / database / dialect）与独立 `packages/core/drizzle-pg` 迁移；类型映射为 `real → double precision`、时间戳 `timestamptz`（秒精度）、文本 `COLLATE "C"`，SQLite 的枚举 text、JSON text 与 0/1 标志语义保持不变
- 启动时自动应用 PG 迁移（`pg_advisory_lock` 防并发，账本 `drizzle.__drizzle_migrations`）并自动建 `sessions` 表；`PG_MIGRATIONS_DIR` 可覆盖迁移目录，`DATABASE_POOL_SIZE` 控制连接池（默认 10）
- 写路径使用 `SERIALIZABLE` + 有界重试（最多 6 次，SQLSTATE `40001` / `40P01`，指数退避 + 抖动）；唯一约束按方言统一分类，重复邮箱/邀请仍 409，重复领取、仲裁与重评仍保持幂等
- 新增 PG session store；成功启动的日志只显示脱敏后的 `DATABASE_URL`（scheme/host/database，不含密码）
- 新增 schema 漂移门禁：PG 套件分别按 SQLite 与 PG 迁移建库，比较表、列类型、默认值、主键、索引与外键，任一分叉即失败
- 新增 `pnpm build:pg`：组装 `.build/core-pg`、对 core/server 做 PG 专用类型检查并产出 `packages/server/dist/server-pg.mjs`；Docker 镜像内置两个入口与 `drizzle-pg`，按 `DATABASE_URL` 选择

### CI

- 新增 `pg` job（`postgres:17` service）：`pnpm build:pg` + `pnpm --filter @queryjudge/server test:pg`（适配器、HTTP、漂移三个套件）
- `docker` job 增加 PG 容器 smoke：同一镜像设置 `DATABASE_URL` 后验证 `/api/health`、`/v1/health` 与首页

### 文档

- README 新增「Postgres（可选）」：Compose / `docker run` 示例、环境变量、启动迁移、单进程与无数据迁移说明；SQLite 仍为默认，Cloudflare Demo 仍用 D1
- CONTRIBUTING 增加本地 PG 临时集群、`PG_TEST_URL` 强制项、`build:pg` 与 PG 迁移/漂移门禁流程

### 未包含

- 无 SQLite → Postgres 数据迁移；PG 从空库开始，去掉 `DATABASE_URL` 即回到原 SQLite 文件，两边数据不自动同步
- 不支持多进程/多副本共享同一 PG；抓取与 LLM 队列、自愈调度器仍是进程内单实例
- Cloudflare / D1 路径与官方 Demo 未改动

## [2.5.1] - 2026-12-06

### Landing Page

- 02 建轮次改用独立查询集名称「耳机类目 · 核心查询集」；三条耳机查询仍只作为查询词展示
- 03 HAI 协同评测改为四模式对比矩阵：常规判定与人工角色分列，明确 AI 级联 / AI 双评的分歧人工盲仲裁、AI 级联故障降级，以及 AI + 人 / 双人评的人工票
- 03 桌面高度从约 808px 收到 720px 以内；961–1024px 常规值换行，641–960px 两列，≤640px 单列
- 修正 HAI 脚注：复评两票分歧、抽检翻案或故障降级后的双人分歧进入仲裁
- 查询集命名与 HAI 矩阵文案进入内容测试；Lighthouse Accessibility / Best Practices / SEO 保持 1.0

## [2.5.0] - 2026-12-06

### 版本化 API 与客户端

- 新增正式版本化 API 前缀 `/v1`；`/api` 保留为冻结别名，两者由同一套路由双挂载，路径、响应形状、状态码、认证与 401/404 语义一致。Node 的 SPA 兜底同时排除 `/api` 与 `/v1`，Web 全部改走 `/v1`
- 新增 `GET /rounds/:id/metrics?per_query=1` 可选字段：返回每个 query 的 NDCG；不带参数时响应与 2.4.0 完全一致
- 新增 MIT 包 `@queryjudge/api-client@0.1.0`：零运行时依赖的类型化 HTTP 客户端，覆盖 CLI / MCP 使用的端点，统一 `apiPrefix`、超时、错误映射与 token 脱敏
- 新增 MIT 包 `@queryjudge/cli@0.1.0`（bin `qj`）：`config set/show/path`、`round create/start/wait`、`export metrics/labels/performance/project`、`baseline save`、`compare`；回归退出 1，用法/配置错误退出 2，API/超时错误退出 3
- `@queryjudge/mcp@0.2.0` 迁移到 `@queryjudge/api-client`，工具名、参数与输出保持不变；默认走 `/v1`，旧服务端可设 `QUERYJUDGE_API_PREFIX=/api`；许可证由 AGPL-3.0 改为 MIT

### 发布流

- 推送 `v*` tag 触发三个 npm 包发布（`pnpm publish` 改写 `workspace:*`，已发布版本自动跳过，幂等）与 GHCR 镜像推送（`<version>` / `<major.minor>` / `latest`）；未配置 `NPM_TOKEN` 时 npm job 明确跳过而不失败，GHCR 使用仓库内置的 `GITHUB_TOKEN`
- 新增客户端边界门禁 `pnpm check:client-boundary`：禁止 api-client / cli / mcp 的源码或依赖引用 `@queryjudge/core|server|worker|web` 与 `@cloudflare/*`，含负向 fixture 测试；CI 在 test job 执行
- CI 增加 Docker 容器的 `/v1/health` 探针；`scripts/e2e-mcp.mjs` 追加 CLI 回归 smoke（config → export metrics → baseline save → compare 通过 → 篡改快照后退出 1）

### 文档

- README 新增 API 版本、CLI、npm/GHCR 发布章节与 CI 回归示例；补齐 `packages/api-client`、`packages/cli` 的安装/配置/错误与退出码说明；CONTRIBUTING 增加三个客户端包的测试、构建与发布约定

## [2.4.0] - 2026-12-06

### Landing Page 重定位

- 主标语改为“AI 驱动的搜索相关性评估”，以 Human-AI（HAI）协同评测机制为核心叙事
- 重做首屏“协同判定台”概念视觉；新增搜索评测痛点、评测结果与多轮对比板块
- 结果板块展示 NDCG@10 / Precision@10 / MRR、关键词级环比与轮次对比，示例数据明确标注
- 质量控制与 AI 支持独立成板块；AI 分析报告以 `Coming soon` 标注
- Landing 文案去除“定稿 / 升级 / 兜底”等内部术语；部署板块改为 SQLite / PostgreSQL / Cloudflare / Node 多环境表述
- 页脚 CTA 按 Demo / 登录 / 初始化 / 控制台状态显示对应文案，页脚登录失败就地提示
- 修复 grade-0 与辅助文字对比度；Lighthouse Accessibility / Best Practices / SEO 均为 100

## [2.3.0] - 2026-12-05

- 新增 `packages/server`：Node 22 + `@hono/node-server` + better-sqlite3，进程内自带 API、队列执行器、调度器与静态资源服务
- 平台中立 `Database` 端口收窄，隐藏 Drizzle 裸 `run`/`all`（core）
- Node 会话存储（SQLite，适配器自建表）、argon2 跨实现兼容（固定向量测试）、崩溃后启动重投 pending 作业
- 根级多阶段 Dockerfile：`docker run -v queryjudge-data:/data -p 3000:3000` 一条命令自部署；CI 增加镜像构建与容器健康检查
- Cloudflare 部署保持不变，仅作为官方 Demo

## [2.2.1] - 2026-12-05

### 修复

- worker 的 miniflare 测试套件改用 20s/30s 的超时预算（与 core 一致），修复 CI 上 demo 重播种测试在 Vitest 默认 5s 内超时的问题；无运行时行为变化

## [2.2.0] - 2026-12-05

### 平台解耦（P2：核心包抽取）

- 拆出私有包 `@queryjudge/core`：领域模型、Hono 路由、Drizzle schema 与迁移全部迁入，`core/src` 不再依赖 Cloudflare
- `packages/worker` 收敛为薄适配器：仅剩入口、`Env`、Cloudflare 绑定适配器与 D1 客户端，复用 core 装配应用
- 新增平台中立的 `Database` 端口（`unitOfWork` / `runSql` / `allSql`），core 的批量写与原生 SQL 统一经端口收口
- core 测试迁到普通 Node + better-sqlite3 运行，直接应用 `packages/core/drizzle/` 真实迁移；worker 仅保留适配层 miniflare 小套件
- 边界门禁扩展并迁至 core：额外禁止 `drizzle-orm/d1`、`db.batch`、`.run(sql` 等回退写法，保留 fixture 测试
- 行为冻结：HTTP、队列、cron、demo、错误码与迁移内容均未改变；`packages/core/drizzle` 为唯一迁移目录（相对 2.1.1 为 100% 重命名）

## [2.1.1] - 2026-12-05

### 修复

- Demo reseed 先清 `api_tokens` 再删用户，修复 demo 租户存在历史 token 时手动/每日重置因外键失败
- 第 4 轮 demo 轮次创建时间落在第 3 轮之后，轮次列表按 1–5 顺序展示；demo 配置创建时间早于校准 run

## [2.1.0] - 2026-12-05

### 平台解耦（P1：运行时端口）

- 引入平台中立的运行时服务端口（数据库与事务、会话、密码哈希、任务队列、调度入口、Workers AI、配置）；Cloudflare 绑定收拢到 `src/adapters/cloudflare/**`，核心路径不再依赖 Cloudflare 类型
- `createApp(buildServices)` 统一应用装配，路由与领域代码经 `services(c)` / `dbFor(c)` 获取能力
- `db.batch` 全部替换为 `unitOfWork` 端口；原生 SQL 收拢至 `db/dialect.ts`；schema 时间戳默认值改为应用层生成（无迁移、DDL 不变）
- 新增边界门禁 `check:boundary` 与 fixture 测试，CI 的 test/deploy job 均执行，防止核心路径回退到 Cloudflare 绑定或绕过事务/SQL 收口
- 行为冻结：HTTP、队列与定时任务契约不变；补齐缺失队列 `503 queue_not_configured` 的路由级测试
- 为后续 Node/Docker 自部署（P3）与 Postgres 方言（P5）打基础

## [2.0.3] - 2026-12-05

### 修复

- CI 部署改用 Node.js 22（wrangler 4.168 要求 >=22.12），并串行执行 workspace 测试以避免 5s 超时；同步 `.nvmrc`、根 `engines` 与 README/CONTRIBUTING 的 Node 版本说明

## [2.0.2] - 2026-12-05

### 演示数据

- Demo 种子新增两条 AI 级联轮次（基线 done / 回归 arbitrating）、双 AI 评分员与校准结论（weighted κ / ECE / 置信度门禁）、核心基准集引用；运行台、路由报表、仲裁台与 AI roster 开箱即有数据

## [2.0.1] - 2026-12-05

### 修复

- 统一列表页主操作位置：查询库、绩效报表、评测轮次的创建/导入/导出按钮移到 `PageHeader` 右上角
- `FilterBar` 移除 actions 槽，只保留筛选与计数，防止按钮位置再次漂移

## [2.0.0] - 2026-12-05

### AI 优先 UI 重构

- 全站切换为深色设计系统：近黑底、靛蓝交互、0–3 相关度热力色、Inter + IBM Plex Mono、直角；认证后应用使用 `html.dark`，公开 Landing 使用 `.dark-surface` 局部作用域
- 新建 `packages/web/src/ui` 自有组件层（primitives + patterns），页面不再直接依赖 Element Plus；迁移守卫 `pnpm --filter web check:ui-imports` 报告 staged 清单，P0–P2 从 31 个文件缩到 13 个
- AI 优先信息架构：项目首页改为运行台；导航重组为运行/资产/AI/设置；AI 评分员独立成组，API Token 归入 AI 分组
- 新轮次判定默认 AI 级联：判定模式改为四张能力卡（AI 级联 / AI 双评 / AI+人 / 双人评），显示人力投入、校准状态与预计人工量
- 轮次详情改为运行台：结论条 + KPI（AI 独立定稿 / AI 参与 / 人工参与 / 仲裁 / token 节省）+ 升级漏斗 + 概览/质量/指标/路由 Tab；状态切换自动刷新指标
- AI 评分员改为 roster：校准结果按当前 model + prompt_version 匹配，展示准确率、weighted κ、ECE 与置信度门禁
- 标注/仲裁统一 TaskShell：4/2/1 列评分按钮、键盘 0–3、提交后自动领题与中性「已提交」；提交前不暴露 AI 票/他人票
- 其余页面迁移到深色 UI：查询库/查询集、黄金题库、搜索源、绩效/我的记录、成员、API Token、项目管理、登录/Setup/考试；宽表固定标识列，一次性密钥/密码暗色可读
- Landing 重做为 AI 级联叙事：HeroCascade（全量 → 单票 → 升级 → 兜底/仲裁）、4 级模式阶梯、运行报告示例、MCP 能力说明
- API Token 页新增「使用方法 / 安全说明」：MCP 三组 51 个工具能力、接入示例、最小权限与吊销边界

### 修复

- 查询集页面恢复「抽样建集」入口与 5 步向导
- 修复 AI 评分员新建弹层因 i18n `@` 未转义导致渲染失败
- 修复深色下白底白字、EP alert/toast 暗色填充、固定列透明、按钮文字对比度、Landing 锚点被 sticky nav 遮挡等问题

## [1.5.0] - 2026-12-04

### LLM 级联评审模式（llm_cascade）

- 第四种轮次评审模式：建轮时选定**主力模型**（便宜、全量初评）与**兜底模型**（强、按需复评）；未触发复评的 pair 单票定稿（零人工），触发后两票一致定稿、分歧走现有人工盲仲裁；相对 `llm_panel` 理论上限省 50% token
- 三触发器（任一命中即复评）：① 置信度低于阈值（默认 0.8，需该配置通过置信度校准门禁）；② 高风险切片（手动标记类目 100%，新类目按用户设置比例确定性抽样）；③ 随机审计流（默认 10%，SHA-256 确定性抽样，审计流分歧率即单票错误率的无偏估计）
- 路由决策逐 pair 落库（`llm_cascade_routings`），单双票金标可回溯；兜底配置不可用时降级单票并在报表计数
- 校准升级：黄金题校准新增 weighted Cohen's κ（线性权重）、分档准确率、置信度校准 ECE；`confidence_gate`（ECE ≤ 0.15）为置信度触发的硬门禁，仅当前 model + prompt_version 的校准通过才解锁；换模型/改模板自动视为校准过期
- 质量网：LLM 推翻率熔断（窗口 50 次，推翻率 ≥ 30% 触发 alert/suspend，QC 页横幅展示）；cascade 轮次 done 后自动分层抽检（单票 pair 2 倍权重，每轮至多一次）；路由报表（触发率/各触发器占比/第二票一致率/审计流分歧率/token 节省）
- 输出契约扩展可选 `confidence` 字段（先理由后置信）；QC 端点补 LLM-LLM 一致率与 κ；项目导出包含 routing 表；迁移 `0016_friendly_aqueduct`

### 修复

- demo 重置未清理 `llm_cascade_routings`，游客建立 cascade 轮次后每日 reseed 会因外键失败（补 wipe + 回归测试）

## [1.4.0] - 2026-12-04

### 开放 API token（M9a）

- Bearer 认证：`Authorization: Bearer qj_…` 与浏览器 session 并存（存在 Bearer 头时优先），两条分支汇合于同一身份上下文——token 完全继承所属用户的角色与租户范围，角色门禁、项目 membership、准入考试等既有校验逐条照常生效；用户被禁用后其全部 token 请求即刻 401
- token 格式 `qj_` + 64 位 hex（共 67 字符），明文只在创建响应出现一次；落库仅 SHA-256 摘要与前缀，最近使用时间按小时节流回写；无固定有效期，吊销即时生效（软吊销、重复吊销幂等）；每用户有效 token 上限 20（超出 409 `token_limit_reached`）
- 管理端点 `POST/GET /api/tokens`、`DELETE /api/tokens/:id`，**仅 session 认证**——用 token 调管理端点返回 403 `session_required`，泄露的 token 不能自我复制或续命；tenant_admin 可 `?all=1` 查看全租户；创建 / 吊销写审计（detail 只含名称与前缀，不含明文与哈希）；演示实例共享账号不发 token（403 `demo_guarded`）
- Web：`/settings/tokens` 管理页（创建对话框展示明文一次 + 复制、列表含用途名/前缀/最近使用/状态、吊销二次确认），入口为右上角用户区钥匙图标；i18n 中文词条补齐

### `@queryjudge/mcp`（M9b）

- 新包 `packages/mcp`：stdio MCP server（npm `@queryjudge/mcp`，bin `queryjudge-mcp`，Node >= 20），纯 HTTP 客户端——不含 Worker 业务代码、不直连 D1/KV，一个工具对一个既有 REST 端点
- 51 个工具：参与测评 8（考试 / 取题 / 判分 / 我的记录 / 盲仲裁）、操作·数据与配置 18（项目 / 查询 / 查询集 / 黄金题库 / 搜索源 / LLM 配置只读与测试）、操作·轮次与评测 16（建轮 / 启动 / 进度 / 结果导入 / 失效处置 / retry·fallback / 重评 / 校准）、分析数据 9（指标 / 对比 / 钻取 / QC / 绩效 / 判定检索 / 标签 CSV / 审计）
- 配置仅环境变量 `QUERYJUDGE_BASE_URL` 与 `QUERYJUDGE_API_TOKEN`，可选 `QUERYJUDGE_TIMEOUT_MS`（默认 10000ms）；缺配置或非法值启动即失败，stderr 打印 Claude Code / Cursor / Codex 配置示例（token 为占位符）
- 工具表驱动（name / description / zod schema / handler），角色与前置条件写入 description 供 Agent 自学；错误统一映射为 MCP `isError` 结果（`error: <code> (HTTP <status>)`），stdio 连接不中断、后续调用不受影响
- 单条结果超过 256KB 按 UTF-8 边界截断并附 `truncated: true`；CSV 端点（标签 / 绩效）以原文返回、绝不 JSON 解析；server instructions 写明三组工具关系与「先考试再取题」等质控前置
- e2e 冒烟脚本 `scripts/e2e-mcp.mjs`（`pnpm e2e:mcp`）：起真实 worker dev + stdio MCP 客户端，用夹具项目跑通考试 → 取题 → 判分 → 我的记录，以及列表 → 轮次 → 指标两条链路；手动 / 发布前执行，不进 CI

### 文档与发布

- README 新增「开放 MCP」章节（三步接入、Claude Code / Cursor / Codex 配置、三组工具速览、安全注意），并替换 M9a 的「后续版本」预告
- 新增 `packages/mcp/README.md`：npm 安装、环境变量表、51 工具分组清单与一句话描述、故障排查表（401 / 403 / `session_required` / `qualification: required` / `invalid_params` 等）

## [1.3.0] - 2026-12-02

### Demo 主页 · 导航 · 术语

- 主页信息刷新：流程 5→6 步（新增「抽样建集」）、特性卡 8→10（新增「数据可见性」「查询集抽样」）、部署表述改为「单 Worker 全栈自部署」、demo 重置口径三处统一为 03:17 (UTC)
- 导航重排：「评测轮次」提入工作组（标注台/仲裁台/评测轮次/我的记录/准入考试），数据组重排为 查询集/查询库
- 术语统一：评测轮次 / 黄金题库 / 判分·判定 / 翻案（13 处文案 + 守卫测试），4 处页面副标题（评测轮次/查询库/查询集/黄金题库）
- 修复 README 标注员可见范围描述（查询集实为 PM/admin）

### 查询集与抽样

- 查询集（query set）：项目级可复用 query 集合实体（迁移 0014：`query_sets` / `query_set_members` + `eval_rounds.query_set_id`），成员记录所属层、入样概率与来源；三种抽样——随机、分层（自动分位 / 手工边界，含「无频次」层）、PPS 频次成比例抽样（排除无频次 query），seed 全程可复现；`POST /api/projects/:id/query-sets/preview` 只算不存，create 落库并审计，另有列表 / 详情（成员分页）/ 改名 / 删除（被轮次引用时 409 `set_in_use`）；搜索源建轮可传 `query_set_id` 从集合取 query，护栏覆盖跨项目 404、空集 409 `empty_set`、demo 环境单轮超 2000 query 409 `demo_round_too_large`（文件导入分支忽略该字段）
- Web：查询集五步建集向导（过滤 → 方法 → 层配额预览 → seed → 命名提交，超 2000 条软警告）、集合列表 / 详情页（成员分页、引用计数、被引用禁删提示）与侧边导航入口；轮次创建向导新增「query 集」选择器（默认全库、选项显示成员数与预计 pair 数、超阈值软警告不阻断、demo 超限错误直译）

## [1.2.0] - 2026-12-01

### 修复（2026-12-01 补充）

- 版本对比 / 报表的 NDCG 标签含未转义的 `@`，vue-i18n 解析抛错导致对比结果永不渲染（`NDCG{'@'}{k}` 转义修复，含挂载回归测试）
- Demo 落地页已登录时不再只显示"进入控制台"：双身份入口始终可用，点击即切换角色（无需先退出）
- Demo 种子补齐工作队列：第 3 轮新增待仲裁案件（双盲分歧票）与失效确认队列条目（含跨轮次快照差异），仲裁台与失效队列不再为空
- 移除各页面冗余的"返回项目"按钮（新导航已覆盖），保留 403 页的出口
- 修复 demo 清库的外键顺序：`assignments.golden_task_id` 引用 `golden_tasks`，访客产生金标作答后旧顺序会让 wipe（及每日定时重置）整体失败——assignments 先于 golden_tasks 删除（含回归测试）

### 项目作用域信息架构与 Demo 双账号

- 全局"当前项目"上下文：顶栏项目切换器 + 按用户持久化；项目内页面全部迁入 `/projects/:id/...`（可分享、可刷新），旧 `/tasks`、`/arbitration`、`/rounds/:id` 等路径自动重定向；失效项目 id 提示并回退到有效项目
- 侧边导航重组为 工作 / 数据 / 管理 / 设置 四组：查询集、轮次与标注台、仲裁台平级；项目管理移至"设置"（新建 / 重命名 / 删除），原项目列表页与项目详情页解体
- 标注台 / 仲裁台按当前项目领题（删除"取第一个项目"的单项目假设）；`GET /api/projects` 排序固定，`GET /api/rounds/:id` 新增（成员可读的轮次基础信息）
- Demo 双账号：`demo-rater@queryjudge.dev`（纯标注员，预置第一轮标注历史）与 `demo-admin@queryjudge.dev`（PM+仲裁），落地页双身份入口；写守卫覆盖两个账号

### 数据可见性（阶段2）

- 我的记录：`GET /api/projects/:id/my/assignments` + 标注台平级页面——本人领取/提交历史（状态筛选、分页），金标任务并入但不暴露身份（source 折叠、不回显正误）
- 判定明细：`GET /api/projects/:id/judgments`（PM/admin）+ 绩效页明细区——按人/按轮次过滤全员判定（含 LLM 票，judge 回退显示配置名）
- 查询结果浏览：查询集页选查询后按轮次切换查看判定结果（复用钻取端点，PM/admin；标注员无入口，防判分污染）
- 金标理由持久化（迁移 0013）：`golden_results.reason` 新列，金标提交的理由不再丢弃——我的记录回显后低分金标行与普通低分行不可区分（此前 `grade<2 ∧ reason=null` 可识别探针）；0013 之前的历史金标行无理由留存，仍显示为空

## [1.1.0] - 2026-11-30

### 演示实例与公开主页

- 项目改名 **QueryJudge**（Worker / D1 等资源名同步改为 `queryjudge`）
- 公开主页 `/`：项目介绍、交互式判分迷你演示、一键进入演示；未登录可访问
- 演示实例（`[env.demo]`，`DEMO_MODE=true`）：种子演示数据（3 个轮次覆盖纯人工 / 人机协同 / 进行中）、公开演示账号 `demo@queryjudge.dev`（PM+rater+arbitrator，无 admin）、每日 03:17 (UTC) 自动重置
- `POST /api/demo/reset` 手动重置端点（Bearer token）与 `GET /api/demo/status` 公开状态端点
- 演示写守卫：演示账号的销毁性端点（删项目、改项目配置、删搜索源 / LLM 配置）返回 403 `demo_guarded`
- 设计变量落地（判分刻度色即品牌色）、登录页分栏、判分按钮刻度色、演示横幅
- CI tag 部署改为 `wrangler deploy --env demo`；自部署默认环境无任何演示逻辑

## [1.0.0] - 2026-11-30

首个正式发布。从系统骨架到判定闭环、增量复用、三层质控、指标报表、搜索源接入、LLM 评分员、绩效审计导出的完整里程碑汇总。

### M1 · 系统骨架

- Monorepo（`packages/worker` Hono API + `packages/web` Vue 3 SPA），Cloudflare Workers + D1 + KV 单包全栈部署
- 自建认证：argon2id 密码哈希、KV session（7 天滑动过期）、首个注册用户自动成为租户管理员、此后邀请制
- 租户/项目/成员管理：全业务表 `tenant_id` 行级隔离，角色门禁（tenant_admin / project_manager / rater / arbitrator）
- tag 触发的 CI/CD 部署流水线（测试 → 前端构建 → `wrangler deploy`）

### M2 · 判定闭环

- 查询/结果 CSV、JSONL 导入（规范化文本哈希去重、幂等比对对落库）
- 轮次生命周期（draft → rating → done）与双人盲评原子派发（判分 0–3、低分理由必填）
- 分歧盲仲裁：A/B 匿名随机排序、不能仲裁自己判过的对、理由必填
- 黄金标签版本化：finalizePair 原子落库、version 递增、每 (project, query, product) 至多一条 active 标签
- 标注台 / 仲裁台 / 轮次详情前端

### M3 · 增量复用

- 黄金标签指纹复用：快照指纹一致即自动复用定稿（`reuse_flag=1`），零人力、不产生新标签版本
- 失效确认队列：指纹变质 pair 入队暂存旧判分，批量 rejudge / 豁免处置，队列清空才能启动轮次
- 复用率统计三分类（reused / fresh_judged / invalidated_pending）
- 下架语义：本轮缺席商品不动历史标签、不参与统计

### M4 · 质量控制

- 黄金题库（手动录入 / 从完结比对对收录）与准入考试（合格才能取题，admin/PM 不豁免）
- 任务内混入黄金题 + 熔断（alert / suspend 两档，最近连续全错或窗口正确率过低触发）
- 双人一致率与 Cohen's Kappa QC 面板
- 抽样重评与翻案回流：done 轮次抽样派给未参与者重评，翻案回仲裁写下一版黄金标签

### M5 · 指标报表

- 轮次 NDCG@k / Precision@k / MRR@k 实时计算，overall + by_category + by_query_type 三层聚合
- 版本对比升降榜：固定口径逐 query delta，单侧缺席为 null 不 coerce
- 钻取追溯：指标数字 → query → pair → 判定明细全链路可回溯
- 覆盖率分桶（reused / human_agreed / arbitration + resample 翻案审计行）

### M6 · 搜索源接入

- 通用 REST 连接器 + generic / Elasticsearch / Solr 三套预置模板（请求模板占位符 + 最小 JSONPath 子集响应映射）
- 凭证 AES-256-GCM 加密落库（`CREDENTIAL_KEY`，缺钥 fail-closed），API 响应恒脱敏
- 建轮次经 `search-fetch` 队列自动抓取召回：业务失败行级重试、系统性异常队列重投、搁浅 job 超时救回
- 连接测试端点与抓取进度可见（fetch 块 + 复用三分类）

### M7 · LLM 评分员

- 多 LLM 配置：OpenAI 兼容（base URL 自动拼 `/chat/completions`）与 Workers AI（零配置 `[ai]` 绑定）两 provider，api_key 加密落库
- 判定模式三选：human（双人盲评）/ human_llm（1 人 + 1 机，省一半人力）/ llm_panel（双机一致零人力），分歧仍走匿名仲裁
- 故障语义：annotate/retry 重置重投、annotate/fallback 降级为双人（部分或全部 LLM 故障都有人工完成路径）
- 按模型黄金题校准（选型工作流）与覆盖率五桶、prompt 模板版本留痕

### M8 · 绩效 · 审计 · 导出 · 发布打磨

- 绩效报表：标注员 / 仲裁员 / LLM 评分员三视角绩效指标（完成量、一致率、推翻率、维持率等 11 项）+ CSV 导出，前端排行榜页
- 审计日志：22 个动作埋点全覆盖（判定/仲裁/失效/熔断/配置/轮次/成员/导出/Cron），best-effort 不阻塞业务，查询端点带过滤分页
- 项目全量导出：tar.gz（18 实体 JSONL + manifest，凭证导出密文原文）与权威标签 CSV
- Cron 自愈：每小时回收超 24h 未答 assignment、恢复提交崩溃楔住的 pair
- backlog 分诊修复：仲裁/重评唯一索引、compare 自比 400、collecting 轮询收敛、members 路由守卫、zod 错误包络统一等
- 发布门面：AGPL-3.0 LICENSE、README 重组（快速开始/部署/接入指南）、CONTRIBUTING（含双许可 CLA 声明）
