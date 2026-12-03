# 开放 MCP · 设计文档

日期：2026-12-02
状态：待批准
前置文档：[2026-11-25-search-relevance-evaluation-design.md](../2026-11-25-search-relevance-evaluation-design.md)（§8 预留了"对外开放 API（API token 鉴权）"，本设计兑现该预留）

---

## 1. 意图与背景

QueryJudge 已有覆盖测评全流程的 REST API 与 Web UI，但用户的 Agent 工具（Claude Code、Cursor、Codex 等）无法接入。本设计提供**开放 MCP**：一个以 stdio MCP server 形态交付的开放接口，让任何 Agent 工具能——

1. **操作测评**：查项目、导入查询/结果、建轮次、启动、看进度、处置失效队列、LLM 故障 retry/降级、触发抽样重评、跑模型校准；
2. **参与测评**：Agent 以评分员/仲裁员身份领题判分、参加准入考试——走与真人完全相同的质控链路（准入考试、黄金题混入、熔断）；
3. **分析数据**：轮次指标、版本对比、判定钻取、QC 面板、绩效报表、标签 CSV、审计日志。

### 为什么做

- 设计文档 §8 早已规划"对外开放 API（API token 鉴权）：推送商品/结果、拉取权威标签与指标——便于用户把测评接进自己的 CI 回归流程"，但一直未实现。MCP 与 API token 是同一枚硬币的两面：token 是认证底座，MCP 是 Agent 时代的消费形态；token 本身同时独立惠及 curl/脚本类 CI 集成。
- "Agent 当评分员"与内置 llm_configs（队列自动出票）互补：llm_configs 是平台托管的模型票，MCP 通道服务"用户自己的 Agent"——用户可以让自己的 Claude/GPT 以 rater 身份走完整质控链路，用平台自己的黄金题与一致率数据回答"我的 Agent 判分靠不靠谱"。

### 反目标（出现即失败）

- MCP 层出现第二套权限语义——任何越权必须以 Worker 既有角色检查（403）为准，MCP 不做、也不绕过任何授权；
- token 明文落库、落日志、进 URL、进审计 detail；
- Agent 参与测评绕过质控（免考试、免黄金题混入、免熔断）；
- 为 MCP 新写一套业务逻辑——MCP 包必须是纯 HTTP 客户端，业务语义唯一来源是 Worker。

## 2. 目标 / 非目标

### 目标（Goals）

1. Worker 新增 API token 认证：`Authorization: Bearer` 与 session cookie 并存于 `requireAuth`，权限完全继承 token 所属用户的角色与租户；
2. token 管理：REST 端点（创建/列表/吊销）+ Web UI 管理页，明文只在创建时返回一次；
3. 新包 `packages/mcp`（npm：`@queryjudge/mcp`）：stdio MCP server，把既定 REST 端点包装为三组约 40 个工具；
4. Agent 以 rater/arbitrator 身份参与测评，质控链路与真人一致；
5. 文档：README 新增「开放 MCP」章节 + `packages/mcp/README.md`。

### 非目标（Non-goals）

- 远程 MCP（Worker 内嵌 `/mcp`、streamable HTTP、OAuth）——stdio 形态被验证后如需再议；
- 以下端点**不进 MCP**（留在 Web UI）：搜索源与 LLM 配置的创建/修改/删除（涉及凭证录入）、成员管理、项目创建/修改/删除、项目全量 tar 导出（二进制大对象不适合 Agent 上下文）、auth/demo/setup 端点；
- MCP 的 resources / prompts 原语——v1 只做 tools；
- API 速率限制与配额（沿用现状：无；自部署单租户场景非问题）；
- 对既有 REST 端点行为的任何修改（唯一例外：`requireAuth` 增加 Bearer 分支，新增 token 管理端点与 `api_tokens` 表）。

## 3. 约束

- Monorepo 现状：pnpm 10、Node >= 20（`.nvmrc`）、`packages/worker`（Hono + Drizzle）+ `packages/web`（Vue 3）；新包须融入同一 workspace 与 `pnpm -r test`；
- MCP 包用官方 `@modelcontextprotocol/sdk`（stdio transport），纯 HTTP 客户端——**禁止**直连 D1/KV 或复用 worker 业务代码；
- Worker 侧改动最小化：不动任何现有路由、角色检查与业务逻辑；认证改动收敛在 `requireAuth` 一个分支；
- 测试栈沿用：worker 用 `@cloudflare/vitest-pool-workers`；mcp 包用 vitest（node 环境）+ mock fetch；
- 演示实例（`DEMO_MODE`）：demoGuard 挂在具体路由上、与认证方式无关，token 请求天然被同一批守卫拦截，无需特殊处理；仅 token 创建端点需显式挂 demoGuard（见 §5.1）。

## 4. 方案权衡（Approaches）

### 4.1 MCP 交付形态（用户已拍板：A）

| 方案 | 取舍 |
|---|---|
| **A. 本地 stdio 包（选定）** | `packages/mcp` 发布 npm，用户 Agent 配置 `npx @queryjudge/mcp` + 环境变量（实例 URL + token）。Worker 改动最小（只加 token 认证）；stdio 是所有 Agent 工具支持最广的传输；tool 层与 Worker 解耦可独立发版 |
| B. Worker 内嵌远程 MCP | 零安装、URL 即连；但 Worker 要实现 MCP 传输与工具层，自部署实例必须升级才有，远程 MCP 的正规认证（OAuth）比 token 重得多 |
| C. 两者共享 core | tool 定义抽共享包 + 两个薄壳；最完整但首步工作量最大。A 的 tool 定义表驱动设计保留了演进到 C 的路径 |

### 4.2 token 校验的接入位置（选定：requireAuth 内分支）

| 方案 | 取舍 |
|---|---|
| **`requireAuth` 内增加 Bearer 分支（选定）** | 有 `Authorization: Bearer qj_…` 走 token 查找，否则走原 session 分支；两条分支汇合于同一个 `c.set("session", {userId, tenantId})`——下游全部角色/租户/项目检查零改动 |
| 独立中间件逐路由挂载 | 几十条路由逐个加，易漏；漏一条就是未授权访问 |
| 反向代理层鉴权 | 自部署无统一代理层，不可行 |

### 4.3 token 权限模型（选定：完全继承用户角色）

token 不引入 scope/只读等第二套权限概念——它就是"用户本人"，角色检查全部沿用。要限制 Agent 能力，就给它建一个只有 rater 角色的账号。这把"最小权限"的决策留给用户，与平台既有授权模型零摩擦。

## 5. 详细设计

### 5.1 API token 子系统（Worker）

**表 `api_tokens`（迁移 0015，drizzle schema 入 `src/db/schema.ts`）：**

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | text pk | `crypto.randomUUID()`（全仓惯例） |
| `tenant_id` | text notnull → tenants | 行级租户隔离惯例 |
| `user_id` | text notnull → users | token 归属人 |
| `name` | text notnull | 用户起的用途名（如 `claude-code-laptop`），≤64 字符 |
| `token_hash` | text notnull unique | 明文的 SHA-256 hex；明文是高熵随机串，无需慢哈希 |
| `prefix` | text notnull | 明文前 10 字符（`qj_` + 7），列表展示用 |
| `created_at` / `last_used_at` / `revoked_at` | integer timestamp | `last_used_at` / `revoked_at` 可空 |

索引：`(user_id)`、`(tenant_id)`；`token_hash` 唯一索引。

**明文格式**：`qj_` + `generateToken()`（复用 `src/auth/crypto.ts`，32 字节 hex = 64 字符），总长 67 字符。只在创建响应中出现一次。

**认证流程（`requireAuth` 改动）**：请求带 `Authorization: Bearer qj_…` 时——SHA-256(明文) 查 `api_tokens`（不存在或 `revoked_at` 非空 → 401）→ 与 session 分支相同地检查 users 行 `status='active'`（用户被 disable 其 token 即刻失效）→ `c.set("session", {userId, tenantId})` 并更新 `last_used_at`（**按小时节流**：仅当距上次更新超 1 小时才写，避免每请求一写，参照 session 续期节流）。无 Bearer 头走原 session 分支，行为逐字节不变。

**管理端点**（session 认证——token 不能管理 token，防止泄露的 token 自我复制/自我续命。落地机制：`requireAuth` 增设 `authMethod: "session" | "token"` 变量，token 管理路由挂 session-only 中间件；混合凭证按 token 处理）：

| 端点 | 说明 |
|---|---|
| `POST /api/tokens` `{name}` | 201 `{id, name, prefix, token}`（`token` 明文仅此一次）；每用户**有效 token 上限 20**，超出 409 `token_limit_reached`；挂 demoGuard（演示账号共享，不发 token） |
| `GET /api/tokens` | 本人 token 列表（id/name/prefix/created_at/last_used_at/revoked_at，不含 hash）；tenant_admin 加 `?all=1` 列全租户（审计需要） |
| `DELETE /api/tokens/:id` | 软吊销（置 `revoked_at`）；本人或 tenant_admin；重复吊销幂等 200 |

zod 校验失败沿用统一 `{error:"invalid_params", issues}` 包络；`token.create` / `token.revoke` 写审计（detail 只含 token id/name/prefix，不含明文与哈希）。

### 5.2 MCP 包（`packages/mcp`）

**形态**：`@queryjudge/mcp`，`bin: queryjudge-mcp`，`type: module`，Node >= 20。配置仅两个环境变量：`QUERYJUDGE_BASE_URL`（实例根，如 `https://queryjudge.example.workers.dev`）、`QUERYJUDGE_API_TOKEN`；缺失即启动失败并打印各 Agent 工具的配置示例。

**结构**：

```
packages/mcp/src/
  client.ts      fetch 封装：base URL 拼接、Bearer 头、超时（默认 10s，
                 QUERYJUDGE_TIMEOUT_MS 可配——大导入/导出不被硬编码超时截断）、
                 {error, issues?} 错误包络 → MCP isError 结果（原样透传 error 码）
  tools/*.ts     按域分文件：participate.ts / operate.ts / analysis.ts
  index.ts       server 装配 + stdio transport；server instructions 写明
                 三组工具关系与质控前置（"先 exam 才能 task_next"等）
```

工具定义**表驱动**：`{name, description, inputSchema(zod), handler(args, client)}`。description 必须写清角色要求与前置条件（如 `task_next`："需要 rater 角色且已通过准入考试；未考试返回 `qualification: required`"）——Agent 靠 description 自学用法。所有路径/查询参数透传既有端点契约；响应 JSON 序列化返回（CSV 类工具以 text content 返回原文），单结果 >256KB 截断并附 `truncated: true`（labels.csv 等长文本保护）。

**工具清单**（命名 `动词_名词`；端点列为既有路由，一个工具对一个端点，不发明新语义）：

**参与测评**（rater / arbitrator token；质控链路与真人一致）：

| 工具 | 端点 |
|---|---|
| `start_exam` / `next_exam_question` / `submit_exam_answer` | `POST /api/projects/:id/exam/start`、`GET …/exam/next`、`POST /api/exam/:assignmentId/submit` |
| `next_task` / `submit_task` | `GET /api/projects/:id/tasks/next`、`POST /api/tasks/:assignmentId/submit` |
| `my_assignments` | `GET /api/projects/:id/my/assignments` |
| `next_arbitration` / `submit_arbitration` | `GET /api/projects/:id/arbitration/next`、`POST /api/arbitration/:pairId/submit` |

**操作测评**（project_manager / tenant_admin token）：

| 工具 | 端点 |
|---|---|
| `list_projects` / `get_project` | `GET /api/projects`、`GET /api/projects/:id` |
| `list_queries` / `import_queries` | `GET /api/projects/:id/queries`、`POST …/queries/import` |
| `list_query_sets` / `get_query_set` / `create_query_set` / `preview_query_set` / `update_query_set` / `delete_query_set` | `…/query-sets` 全 CRUD + preview |
| `list_golden_tasks` / `create_golden_task` / `update_golden_task` | `…/golden-tasks` GET/POST/PATCH |
| `list_rounds` / `get_round` / `create_round` / `start_round` / `get_round_progress` / `import_results` | `POST/GET /api/projects/:id/rounds`、`GET /api/rounds/:id(/progress)`、`POST …/start`、`POST …/import-results` |
| `retry_round_fetch` | `POST /api/rounds/:id/fetch/retry` |
| `retry_llm_annotate` / `fallback_llm_to_human` | `POST …/annotate/retry`、`POST …/annotate/fallback` |
| `list_invalidations` / `resolve_invalidations` | `GET/POST …/invalidations(/resolve)` |
| `start_resample` | `POST /api/rounds/:id/resample` |
| `list_llm_configs` / `test_llm_config` | `GET …/llm-configs`、`POST …/:cid/test`（配置的写操作留 UI：涉及 api_key 凭证） |
| `run_llm_calibration` / `list_llm_calibrations` / `get_llm_calibration` / `retry_llm_calibration` | `POST …/llm-configs/:cid/calibrations`、`GET …/llm-calibrations(/:rid)`、`POST …/:rid/retry` |
| `list_search_sources` / `test_search_source` | `GET …/search-sources`、`POST …/:sid/test`（写操作留 UI：涉及凭证） |
| `list_search_source_templates` | `GET /api/search-source-templates` |

**分析数据**（登录即可读；报表类端点本身要求 PM/admin，越权 403 原样透传）：

| 工具 | 端点 |
|---|---|
| `get_round_metrics` | `GET /api/rounds/:id/metrics`（k/gain/weight/relevance_threshold 参数透传） |
| `compare_rounds` | `GET /api/rounds/:a/compare/:b` |
| `get_query_judgments` | `GET /api/rounds/:id/queries/:queryId/judgments` |
| `get_round_qc` | `GET /api/rounds/:id/qc` |
| `get_performance` / `get_performance_csv` | `GET /api/projects/:id/performance(.csv)` |
| `search_judgments` | `GET /api/projects/:id/judgments`（按人/轮次下钻明细） |
| `export_labels_csv` | `GET /api/projects/:id/labels.csv` |
| `list_audit_logs` | `GET /api/projects/:id/audit-logs` |

### 5.3 前端 token 管理页

`/settings/tokens`（全体登录用户可达）：创建对话框（输入名称 → 展示明文一次 + 复制按钮 + "只显示一次"警示）、列表（名称/前缀/创建时间/最近使用/状态）、吊销（二次确认）。入口放 AppLayout 的 header-user 区（该处现无独立用户菜单，以小下拉或链接形式加入口，位置可后续再挪）。i18n 中文语言包新增词条，无硬编码字符串。

### 5.4 文档

- README 新增「开放 MCP」章节：创建 token → 各 Agent 工具配置示例（Claude Code / Cursor / Codex 的 mcp JSON 各一段）→ 三组工具速览 → 安全注意（token 保密、按角色建专用账号发最小权限 token、吊销途径）；
- `packages/mcp/README.md`：包级安装/配置/工具清单/故障排查（401=token 失效、403=角色不足、qualification required=先考试）。

## 6. 安全

- 明文 token 只在 `POST /api/tokens` 响应出现一次；落库仅 SHA-256 哈希；不落日志、不进 URL、不进审计 detail、不出现在任何 GET 响应；
- token 不能管理 token（管理端点仅 session 认证），泄露的 token 无法自我复制；
- 吊销即时生效（D1 行级判断，无缓存）；用户被 disable 后其全部 token 即刻 401（与 session 同一 users.active 检查）；
- 权限完全继承用户角色；MCP 透传 Worker 的 401/403，不包装、不放大；
- MCP 包不持久化任何数据，token 只从环境变量读取；
- 传输安全依赖部署侧 TLS（Cloudflare 默认提供）。

## 7. 测试策略

- **Worker**（cloudflare vitest 池）：token 生命周期（创建/列表/吊销/上限 409/幂等吊销）、Bearer 分支（rater token 领题成功、PM token 建轮次成功、rater token 调 PM 端点 403、吊销后 401、disabled 用户 token 401、无效 token 401）、`last_used_at` 节流（一小时内不重复写）、审计行（create/revoke、detail 无敏感值）、session 分支回归（原认证测试全绿即覆盖）；
- **MCP 包**（vitest node + mock fetch）：client 错误包络映射（`{error}` → isError）、超时、工具 inputSchema 校验拒绝坏参数、代表性 handler 的请求构造（方法/路径/路径参数/查询参数/body 逐字段）、>256KB 截断；
- **e2e 冒烟**：测试脚本起 worker dev（Miniflare 全套）+ MCP server（InMemoryTransport 直连），用测试夹具项目跑通 `next_task → submit_task` 与 `get_round_metrics` 两条链路。

## 8. 里程碑切分建议

| 里程碑 | 内容 | 出口标准 |
|---|---|---|
| M9a token 子系统 | 迁移 0015 + requireAuth Bearer 分支 + 管理端点 + 前端页 + 审计 | token 创建/吊销/认证全链路测试绿；UI 可走查 |
| M9b MCP 包 | client + 三组工具 + 单测 | `pnpm -r test` 绿；工具清单与本文件 §5.2 一致 |
| M9c 文档与发布 | README 章节 + 包 README + e2e 冒烟 + npm 发布（手动） | 新用户按 README 10 分钟接入一个 Agent 跑通判分 |

## 9. 已定的关键决定（供审阅）

1. 形态：本地 stdio npm 包（用户拍板）；远程 MCP 留作后续；
2. token 权限模型：完全继承用户角色，无 scope 概念；最小权限靠"建专用角色账号"实现；
3. token 校验接入点：`requireAuth` 内 Bearer 分支，下游零改动；
4. token 管理端点仅 session 认证（token 不能管理 token）；创建端点挂 demoGuard；
5. 明文 `qj_`+64 hex，SHA-256 哈希落库；每用户有效 token 上限 20；
6. 凭证类写端点（搜索源/LLM 配置写、成员管理、项目写、全量导出）不进 MCP；
7. Agent 参与测评走完整质控链路，无任何豁免；
8. MCP 包纯 HTTP 客户端，一工具对一端点，不发明新业务语义；
9. 工具表驱动定义，description 承载角色/前置说明，供 Agent 自学；
10. 测试：worker 池内测试 + mcp vitest + InMemoryTransport e2e 冒烟。

## 10. 留给实施者的空间

- 各工具 description 的具体措辞（中英均可，建议英文为主、面向 Agent）；
- zod → JSON Schema 的具体转换方式（SDK 自带能力或 `zod-to-json-schema`）；
- 截断阈值（256KB 为初值，可按实测调整）；
- npm scope/包名可用性核查（`@queryjudge/mcp` 被占则换名）；
- e2e 冒烟的具体编排（脚本形态、是否进 CI）；
- MCP server `instructions` 字段的最终文案。
