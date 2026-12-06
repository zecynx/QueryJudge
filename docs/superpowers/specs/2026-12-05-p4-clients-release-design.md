# P4 客户端与发布流设计

- 日期：2026-12-05
- 状态：待批准
- 上位设计：`docs/superpowers/specs/2026-12-05-cloudflare-decoupling-design.md` §8（P4）
- 前置：P1–P3 已完成，`v2.3.0` 已发布；`v2.4.0` 已被 Landing 重定位占用，P4 使用 `v2.5.0`。

## 1. 意图与为什么

P3 之后，功能已经能在 Cloudflare 与 Node 两种 runtime 上跑，但“正式产品面”还没有成形：

- 所有路由仍挂在 `/api`，没有版本承诺，客户端无法区分“兼容别名”和“正式接口”。
- 唯一的官方客户端 `@queryjudge/mcp` 自己实现了一套 HTTP 层；CLI 不存在。
- 发布流只覆盖 Cloudflare Demo，npm 包与 Docker 镜像都没有自动发布。
- 团队想做 CI 回归门禁时，没有可脚本化的“发起评分 → 等待 → 导出 → 与基线比较 → 非零退出”路径。

P4 要交付的是：**一个版本化的 REST 产品面，一套共享的类型化客户端，一个可进 CI 的 CLI，以及可重复的发布流。** Cloudflare Demo 仍然只是官方 Demo；Node 自部署继续是一等路径。

## 2. 目标 / 非目标 / 反目标

### 目标

1. **`/v1` 正式路径 + `/api` 冻结别名**：同一套路由双挂载；`/api` 的路径、响应形状、状态码、401/404 语义完全不变。
2. **`@queryjudge/api-client`**（MIT，零运行时依赖）：覆盖 CLI 与 MCP 实际使用的全部端点，是这两个客户端唯一的 HTTP 入口与类型来源。
3. **`@queryjudge/cli`**（MIT，bin `qj`）：配置 token、发起/启动/等待评分轮、导出 JSON/CSV、保存/读取基线、与基线比较并按回归给出非零退出码。
4. **`@queryjudge/mcp` 基于 api-client**：工具名、参数 schema、输出格式、错误映射保持不变；许可从 AGPL 改为 MIT，版本 `0.2.0`。
5. **发布流**：`v*` tag 触发三个 npm 包发布（幂等）与 GHCR 镜像推送；没有凭据时明确跳过而不是失败。
6. **基线对比 A+B**：A = 与同项目另一轮比较；B = 与本地快照文件比较。两者共用同一比较器、同一份输出、同一套退出码。
7. **Web 使用 `/v1`**：通过唯一的 `api()` helper 切换，调用点与现有测试不动。
8. 每期收尾：Demo 可部署、CI 常绿；CHANGELOG 记录 `2.5.0`。

### 非目标

- Postgres 方言、分布式 worker、K8s/Helm（P5 或更后）。
- Web 功能改动；Web 迁入 api-client（后续独立事项）。
- OpenAPI/JSON Schema 生成、从 schema 生成客户端类型。
- CLI 管理 API token（token 只能由 Web 会话签发，安全不变式不动）。
- Cloudflare D1 → SQLite 数据迁移工具。
- 自动重试/断点续跑评分轮；CLI 保持确定性、可重入的显式轮询。

### 反目标

- 任何客户端 import `core` / `server` / `worker` / `web`（包括 type-only 的运行时依赖）。
- `/api` 任何可观察行为变化。
- 发布流依赖手工步骤或“先推 main 再打 tag”的顺序。
- 客户端只能对自建 Node 服务器工作而不能对 Cloudflare Demo 工作（反之亦然）。
- CLI 变厚：在客户端重新实现指标、评分或业务规则。

## 3. 约束

**行为冻结（沿用 P3）**

- `/api` 的 HTTP 路径、响应形状、错误码、队列消息体、`ack`/`retry`、cron、demo 行为不变。
- core 不得出现 `@cloudflare/`、`c.env.`、`db.batch(`、`.run(sql`、`drizzle-orm/d1`；`unixepoch()` 仅限既有三个文件。
- 不新增迁移；`packages/core/drizzle` 仍是唯一主 schema/迁移目录。
- Node runtime 依赖仍只允许 `@hono/node-server`、`better-sqlite3`、`drizzle-orm`、`argon2-wasm-edge`、`@queryjudge/core`。

**新增约束**

- api-client 运行时零依赖，只用全局 `fetch`、`AbortSignal.timeout`；Node `>=20`（与 MCP 一致），CI 用 22。
- api-client / cli / mcp 的 `package.json` 不得出现 `@queryjudge/core`、`@queryjudge/server`、`@queryjudge/worker` 依赖。
- 客户端默认走 `/v1`；服务端版本低于 2.5.0 时用户需显式设 `QUERYJUDGE_API_PREFIX=/api`（CLI 错误信息必须提示这一点）。
- `npm` 发布必须幂等：目标版本已存在则跳过并记录，不失败。
- `v*` tag 对应的仓库版本写入 CHANGELOG；包版本独立演进（见 §5.7）。
- 不做 tag / push 由执行阶段按用户指令处理；本设计只定义流水线。

**已确认的产品决定**

- 基线：A+B 都要（用户选择）。
- 对比口径：NDCG@k，默认 k=10；`max_drop` 是“可容忍的最大降幅”，即 `delta >= -max_drop` 通过、`delta < -max_drop` 回归（恰好等于阈值算通过）；可选单 query 门禁同规则。

## 4. 方案与取舍（已选定）

### 4.1 版本化路径

- **方案 1（选定）**：在 core `createApp` 内把所有路由收进一个 `apiApp`，然后 `app.route("/v1", apiApp)` 与 `app.route("/api", apiApp)` 双挂载。
  - 优点：一份路由定义，两个前缀行为由构造保证一致；`/api` 冻结不需要第二套实现。
  - 代价：`app.ts` 需要一次机械重构，把 `/api/health`、`/api/setup/status` 一并移入 `apiApp`；需要显式测试两个前缀的裸路径与未知道路。
- 方案 2：前缀重写中间件把 `/v1/*` 改写成 `/api/*`。单挂载，但 `c.req.path` 会被改写，影响错误信息与测试；Hono 下实现脆弱。
- 方案 3：为每个前缀分别注册路由。显式但重复，容易漂移。

`/v1` 与 `/api` 对应用暴露相同语义（匿名未知道路 401、已认证未知道路 404、裸路径一致），两者都不返回 SPA；`/v1` 不是“默认 404 的新面”。

### 4.2 基线对比（A+B）

- **方案 1（选定）**：给 `GET /rounds/:id/metrics` 增加可选 `per_query=1`，返回该轮每个 query 的 NDCG；CLI 把“轮次”和“快照文件”都归一成同一个 `MetricSet`，用同一个比较器。
  - `/api/rounds/:id/metrics` 不带参数时响应逐字节不变，因此不破坏冻结。
  - A：分别抓基线与当前的 metrics；B：读 `queryjudge.baseline/v1` 快照。
  - 优点：一套输出、一套退出码、单 query 门禁对 A/B 都成立。
  - 代价：服务端一处可选响应字段 + 测试。
- 方案 2：A 用现有 `/rounds/:a/compare/:b`（带 per-query），B 用 metrics（仅总体/分桶）。零服务端改动，但两种输出形状，B 不能做单 query 门禁。
- 方案 3：CLI 拉原始判定自己算 NDCG。客户端重复指标逻辑，违背“薄客户端”，否决。

### 4.3 api-client 覆盖范围

- **方案 1（选定）**：覆盖 CLI 与 MCP 实际用到的端点（MCP 现有工具约 45 个端点 + CLI 需要的 rounds 列表/创建/启动/metrics/compare/export），一个端点一个类型化方法；底层 `request` 保留为受控逃生口并标注“非兼容承诺”。
  - 优点：工作量有界；每个真实调用路径都有类型；不需要凭空为无人使用的端点维护类型。
  - 代价：未覆盖端点（auth/tokens/demo 等）在客户端里没有类型，未来 Web 迁入时需要补。
- 方案 2：62 个端点全量类型化。声明最强，但全部手写、无生成器，漂移风险与工作量显著更大。
- 方案 3：只迁传输层，端点仍裸 `request`。最省，但没有兑现“类型唯一来源”。

### 4.4 CLI 技术形态

- TypeScript + `node:util` `parseArgs`，除 `@queryjudge/api-client` 外无运行时依赖（发布体积小、审计面小）。
- 单一 bin：`qj`（`queryjudge` 作为 npm 包名，不再注册第二个 bin，避免命名冲突）。
- 输出：人类可读为默认；`--json` 输出稳定结构供 CI 解析；导出命令可写文件或 stdout。
- 不做交互式提示、不做 TUI；所有输入来自参数/环境变量/配置文件。

### 4.5 MCP 改造

- 保留 `packages/mcp/src/tools/*` 的工具名、描述、zod 参数、结果截断与错误文案。
- 删除自带 `src/client.ts` 的传输实现，改为 `@queryjudge/api-client`；MCP 只保留 env 配置解析（`QUERYJUDGE_BASE_URL`、`QUERYJUDGE_API_TOKEN`、`QUERYJUDGE_TIMEOUT_MS`）与工具编排。
- 新版本默认 `/v1`；已发布的 `0.1.x` 继续走 `/api`，服务端别名保证其不受影响。

## 5. 设计细节

### 5.1 `/v1` 与 `/api` 双挂载

`packages/core/src/runtime/app.ts`：

```ts
function createApiApp(): Hono<AppEnv> {
  const api = new Hono<AppEnv>();
  api.get("/health", (c) => c.json({ ok: true }));
  api.get("/setup/status", async (c) => { ... });
  api.route("/auth", authRoutes);
  api.route("/tokens", tokensRoutes);
  api.route("/demo", demoRoutes);
  api.route("/", membersRoutes);
  api.route("/projects", projectsRoutes);
  // ...其余模块，路径与今天 /api 之下的相对路径一致
  return api;
}

export function createApp(buildServices): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use("*", withServices(buildServices));
  app.onError(...);
  const api = createApiApp();
  app.route("/v1", api);
  app.route("/api", api);
  return app;
}
```

要求：

- 两个前缀挂载同一个 `api` 实例；不得复制路由定义。
- `/api` 的既有测试必须不改断言通过。
- **`/v1` 对应用看到的语义与 `/api` 完全一致**：匿名未知道路 401（`membersRoutes` 的 `use("*")` 组合到两个前缀）、已认证未知道路 404、裸路径同 `/api`。不把 `/v1` 做成“默认 404”。
- Node server 的 SPA 兜底必须同时排除 `/api` 与 `/v1`（`packages/server/src/http/app.ts` 增加 `/v1` 分支），否则已认证的 `/v1/does-not-exist` 会返回 `index.html` 200。这是本设计唯一需要改 server 的运行时点。
- Cloudflare 的 assets 层可能对浏览器导航返回 SPA；JSON 客户端由 api-client 的 HTML 检测兜底（§5.5）。
- 新增测试：`/v1/health`、`/v1/setup/status` 与 `/api` 等价；`/v1`、`/v1/does-not-exist` 在匿名/已认证下与 `/api` 行为矩阵一致；Node 的 `/v1/does-not-exist` 不返回 SPA。

### 5.2 metrics 的 `per_query=1`

`GET /{api}/rounds/:id/metrics?k=&gain=&weight=&relevance_threshold=&per_query=1`

- `per_query` 只接受 `1`/`true`；缺失时响应与今天完全一致（无 `per_query` 键）。
- 服务端早于 2.5.0 会忽略该参数且不返回 `per_query`；客户端不得静默降级（见 §5.4 的前置条件）。
- 存在时追加：

```json
"per_query": [
  {
    "query_id": "...",
    "query_text": "...",
    "ndcg": { "10": 0.83, "20": 0.79 }
  }
]
```

- 顺序与 `metrics.perQuery` 一致（现有计算顺序，不额外排序）。
- `ndcg` 的键是 JSON 字符串；客户端按 `String(k)` 读取。
- 权限、404、过滤语义与当前 metrics 完全一致。

### 5.3 快照格式 `queryjudge.baseline/v1`

```json
{
  "format": "queryjudge.baseline/v1",
  "created_at": "2026-12-05T12:00:00.000Z",
  "project_id": "...",
  "round_id": "...",
  "round_name": "checkout-v1",
  "round_status": "done",
  "k": 10,
  "gain": "exp",
  "weight": "frequency",
  "relevance_threshold": 2,
  "overall_ndcg_at_k": 0.8123,
  "per_query": [
    { "query_id": "...", "query_text": "red shoes", "ndcg_at_k": 0.91 }
  ]
}
```

规则：

- `baseline save` 只允许对 `status === "done"` 的轮次快照；其他状态退出 2。`round_status` 记录该值。
- `k`/`gain`/`weight`/`relevance_threshold` 记录的是 metrics 响应实际使用的值（不是命令行默认值的猜测）；`relevance_threshold` 尤其只能来自响应，因为服务端会按评分等级推导。
- `baseline save` 和 `compare` 都接受 `--gain`、`--weight`、`--relevance-threshold`（以及 `--k`），映射到 metrics 查询参数。
- `compare --baseline <file>` 使用快照内的 `k`/`gain`/`weight`/`relevance_threshold`；命令行显式传了与快照不同的值 → 退出 2，不做静默覆盖。
- 读取时 `format` 不匹配或有字段缺失 → 退出 2，提示格式版本。
- 快照不包含凭据、token、endpoint；可以安全提交到仓库或作为 CI 产物。

### 5.4 比较器语义

比较对象是 `MetricSet`：`{ k, overall_ndcg_at_k: number | null, per_query: Map<queryId, { queryText, ndcgAtK }> }`。

**前置条件（`compare` 与 `baseline save` 都执行，违者退出 2）**

- 轮次必须是 `status === "done"`；`rating`/`arbitrating`/`collecting`/`draft` 都视为“指标尚不可比较”，提示先 `qj round wait`。
- `compare` 的当前轮与基线轮必须属于同一项目：分别读 `GET /rounds/:id` 的 `projectId` 比较；跨项目退出 2。
- 基线轮与当前轮相同（自比较）→ 退出 2。
- `compare --baseline <file>`：快照的 `project_id` 与当前轮项目不同 → 退出 2。
- 服务端响应缺少 `per_query`（早于 2.5.0 或参数被忽略）→ 退出 3，提示服务端版本；显式 `--overall-only` 可降级为只看总体（此时跳过所有单 query 门禁）。

**计算规则**

- `overall_delta = current.overall − baseline.overall`；任一侧为 `null`（该轮没有已定稿的 query）时，该次比较失败并退出 3，提示“round has no graded pairs”。
- `per_query` 是两侧的并集；某一侧缺失时该侧为 `null`，`delta` 为 `null`，不计入回归。
- 默认回归条件：`overall_delta < -max_drop`（`max_drop` 默认 `0.02`）；`delta === -max_drop` 通过。
- 可选 `--max-query-drop X`：任一共享 query 的 `delta < -X` 即视为回归（恰好等于 `-X` 通过）；默认关闭。命中的 query 全部列在 `regressions` 中；`--overall-only` 时该选项非法（退出 2）。
- 输出（`--json` 时稳定）：

```json
{
  "format": "queryjudge.comparison/v1",
  "k": 10,
  "baseline": { "source": "round", "round_id": "...", "overall_ndcg_at_k": 0.81 },
  "current": { "round_id": "...", "overall_ndcg_at_k": 0.78 },
  "overall_delta": -0.03,
  "thresholds": { "max_drop": 0.02, "max_query_drop": null },
  "regressions": [],
  "shared_queries": 42,
  "per_query_included": true,
  "pass": false
}
```

- 人类可读输出：总体一行、回归 query 表、结论；不带颜色时不依赖 TTY。
- 退出码：`0` 通过；`1` 回归；`2` 用法/配置/快照格式/前置条件错误；`3` 超时或 API 错误（含无指标、服务端缺 `per_query`）。

### 5.5 api-client

**结构（示意）**

```
packages/api-client/
  src/index.ts          createClient / 类型导出
  src/transport.ts      buildUrl、认证头、超时、错误解析、token 脱敏
  src/types.ts          共享响应类型（RoundMetrics、RoundProgress、PerformanceReport…）
  src/resources/*.ts    按资源分组的方法
  test/*.test.ts
```

**调用方式**

```ts
const client = createClient({ baseUrl, token, timeoutMs, apiPrefix = "/v1", fetch? });
await client.rounds.metrics(roundId, { k: [10], perQuery: true });
```

- `fetch` 可注入（测试与 CLI 的 e2e 用），默认全局 `fetch`。
- 传输层负责：URL 拼接与尾斜杠归一、query 序列化（`undefined` 跳过）、`Authorization: Bearer`、超时、非 2xx 错误映射。
- 错误：`ApiError { status, code, issues? }`；非 JSON 错误体回退 `http_<status>`；传输失败原样抛出（沿用 MCP 现有语义）。
- **HTML 检测**：JSON 请求收到 2xx 但 `content-type` 是 `text/html`（旧服务端的 SPA 兜底）时，抛 `ApiError(status, "unexpected_html")`，`message` 含“服务端可能早于 2.5.0，升级或设置 `QUERYJUDGE_API_PREFIX=/api`”。CLI 把它映射为退出 3 并原样打印提示；MCP 保持 `error: unexpected_html` 的错误结果格式。
- token 脱敏：任何错误信息里出现 token 都用 `<redacted>` 替换（沿用现有实现）。
- 二进制/文本：`requestBytes` / `requestText` 用于 `labels.csv`、`performance.csv`、项目 tar.gz。
- 每个资源方法内部拼相对路径（不含前缀），前缀由传输层统一加，保证 `apiPrefix` 可切换。
- 请求级 `timeoutMs` 可覆盖客户端默认值；导出（labels/performance CSV、project tar.gz）默认用 5 分钟，避免默认 10 秒在流式大响应中途 abort。
- `rounds.metrics` 的返回类型把 `per_query` 标为可选；需要它的调用方（CLI 基线）自己检查缺失并报错，传输层不伪造。

**覆盖范围**：MCP 现有工具用到的端点 + CLI 所需端点，按资源分组：projects、queries、query-sets、search-sources、golden-tasks、llm-configs、llm-calibrations、rounds、metrics/compare、qc、invalidations、resample、tasks、judgments、exam、arbitration、audit、performance、export。不覆盖 auth/tokens/demo（本期 CLI/MCP 不用；token 由 Web 签发）。

### 5.6 CLI 命令面

全局：`--base-url`、`--token`、`--api-prefix`、`--timeout <seconds>`（整条命令的总预算，默认 1800）、`--interval <seconds>`（轮询间隔，默认 5）、`--json`、`--config <path>`、`--help`、`--version`。

配置解析优先级：命令行 > 环境变量 > 配置文件。环境变量：`QUERYJUDGE_BASE_URL`、`QUERYJUDGE_API_TOKEN`、`QUERYJUDGE_API_PREFIX`、`QUERYJUDGE_TIMEOUT_MS`（沿用 MCP 命名；`--timeout` 秒与 `QUERYJUDGE_TIMEOUT_MS` 毫秒不冲突，前者是命令预算，后者是单请求超时）。

- `qj config set --url <base> --token <qj_...>`：写 `~/.config/queryjudge/config.json`（目录 0700、文件 0600；已存在则原子替换）。
- `qj config show`：打印生效配置，token 只显示末 4 位。
- `qj config path`：打印配置文件路径。
- `qj round create --project <id> --name <name> [--search-source <id>] [--query-set <id>] [--top-n <n>] [--judging <json>] [--start] [--wait]`
  - 有 `--search-source`：轮次进入 `collecting`；`--start` 会先轮询到 `draft`（用同一条命令的 `--timeout`/`--interval`，与后续等待共享预算），再调用 start；超时退出 3 并打印最后一次状态。
  - 无 `--search-source`：文件导入轮次（`draft`，无 pairs）；`--start` 会返回服务端 `no_pairs`，CLI 原样报错（退出 3，因为是服务端拒绝）。
  - `--wait` 在 start 之后复用 `round wait` 的终态轮询，共享同一预算。
- `qj round start <round-id>`
- `qj round wait <round-id>`：轮询 `GET /rounds/:id`，`done` → 0；超时 → 3，并打印最后一次进度；`rating`/`arbitrating` 继续等；`collecting`/`draft` 视为“需要人工操作”，立即退出 3 并提示 `qj round start`。
- `qj export metrics <round-id> [--k 10] [--gain exp|linear] [--weight frequency|none] [--relevance-threshold <n>] [--format json|csv] [-o file]`
- `qj export labels --project <id> [-o file]`：CSV 原样透传（含 BOM）。
- `qj export performance --project <id> [--format json|csv] [-o file]`
- `qj export project <project-id> [-o export.tar.gz]`：二进制 tar.gz。
- `qj baseline save <round-id> -o <file> [--k 10] [--gain …] [--weight …] [--relevance-threshold …]`：先确认轮次 `done`，再取 `per_query=1` 的 metrics。
- `qj compare <round-id> (--baseline-round <id> | --baseline <file>) [--k 10] [--gain …] [--weight …] [--relevance-threshold …] [--overall-only] [--max-drop 0.02] [--max-query-drop <x>] [--json]`
- `qj round create ... --start --wait --baseline-round <id>` **不**提供；CI 用两条命令组合（`round create/start/wait` 与 `compare`），保持每个命令单一职责。

文件写入：`-o -` 表示 stdout；写入失败退出 2。

`round wait` 轮询使用固定间隔并可被 `--interval` 覆盖；不做指数退避，避免 CI 行为不可预测。HTTP 层不做自动重试。

**`export metrics` 的 CSV 形状**（计划中定死）：首行 `query_id,query_text,ndcg_at_k`；每个 per-query 一行；总体指标另起一段 `OVERALL,<ndcg_at_k>`（或等价的两段式，与 performance.csv 的风格一致）。

### 5.7 MCP 迁移与许可

- `packages/mcp/package.json`：`license: "MIT"`，`version: "0.2.0"`，`dependencies` 增加 `@queryjudge/api-client: workspace:*`（发布时替换为具体版本）。
- `packages/mcp/LICENSE` 替换为 MIT 文本；`README.md` 增加“MIT licensed”说明。
- 配置模块保留（`QUERYJUDGE_BASE_URL`、`QUERYJUDGE_API_TOKEN`、`QUERYJUDGE_TIMEOUT_MS` 的解析与错误提示不变），新增 `QUERYJUDGE_API_PREFIX`（默认 `/v1`，设为 `/api` 可兼容 2.3.0 服务端）；`ApiClient` 改为 api-client 的实例；`result.ts` 的截断与错误映射不变。
- 工具实现从 `client.request("GET", "/api/...")` 改为 `client.<resource>.<method>(...)`；路径编码、query 过滤逻辑移入 api-client 或保留在工具层（由计划决定，原则是不改变行为）。
- **测试验收**：工具测试的 mock 层需要重写（从 stub `request` 改为 stub 资源方法），但每个工具必须保留“调用目标资源方法、传对路径参数与 query”的断言；不允许删测试、跳过工具或降低覆盖。行为等价 + 端点断言保留，是本次迁移的通过标准。
- `scripts/e2e-mcp.mjs` 保留并适配新客户端；它继续证明真实 worker + stdio MCP 全链路（新 MCP 走 `/v1`）。

### 5.8 Web 切换到 `/v1`

- `packages/web/src/api/client.ts` 的 `api()` 在 `fetch` 前把以 `/api/` 开头的路径替换为 `/v1/`；调用点与现有 mock 断言不变。
- `PerformancePage.vue` 中直接 `fetch('/api/.../performance.csv')` 改到 `/v1`（或复用 helper）。
- `/api` 仍可用，因此回滚只需还原 helper。

### 5.9 发布流

**npm（tag 触发、幂等）**

- 新 job `publish-npm`：`if: startsWith(github.ref, 'refs/tags/')`，`needs: preflight`（复用现有“tag 必须对应 main 上绿色 CI”的保证）。
- 步骤：安装 → 构建 api-client / cli / mcp → 对每个包执行 `npm view <name>@<version>`：
  - 已存在：打印 `skip <name>@<version> (already published)`，继续。
  - 不存在：`pnpm publish --access public --no-git-checks`（必须用 pnpm：它会把 mcp 的 `workspace:*` 依赖改写成具体版本；`npm publish` 会原样发布 `workspace:*`）。
- 凭据：`NPM_TOKEN`；未配置时整个 job 打印跳过说明（与 Cloudflare secrets 的既有模式一致），不让 tag 失败。
- 权限：`contents: read`，不需要 `id-token`（不做 provenance，本期保持简单）。

**Docker（tag 触发推送）**

- 扩展现有 `docker` job：非 tag 仍只构建与健康检查；tag 时登录 GHCR 并推送：
  - `ghcr.io/<owner>/queryjudge:<repo-version>`（如 `2.5.0`）
  - `ghcr.io/<owner>/queryjudge:<major.minor>`（如 `2.4`）
  - `ghcr.io/<owner>/queryjudge:latest`
- 权限：`packages: write`；登录用 `GITHUB_TOKEN`。
- tag 的推送必须发生在 preflight 成功之后；非 tag 的 docker job 行为不变。

**版本**

- 仓库 tag：`v2.5.0`，CHANGELOG `2.5.0`。
- 包版本：`@queryjudge/api-client@0.1.0`、`@queryjudge/cli@0.1.0`、`@queryjudge/mcp@0.2.0`（已发布的 `0.1.0` 不能覆盖，MIT 重新发布必须升版本）。
- 包版本独立于仓库 tag；发布 job 不校验两者相等，只保证幂等。

### 5.10 包元数据与构建

- api-client：`exports` 指向 `dist/index.js` + `dist/index.d.ts`；`files: ["dist","README.md","LICENSE"]`；`sideEffects: false`；ESM；`tsc` 产 declaration。
- cli：同上 + `bin: { "qj": "dist/index.js" }`；源码首行 shebang；build 后 `chmod +x dist/index.js`；`files` 含 `dist`、README、LICENSE。
- mcp：现有构建方式不变，`files: ["dist"]` 维持。
- 每个包补最小 README（安装、配置、一个示例），npm 页面不空白。
- LICENSE：api-client / cli 新建 MIT；mcp 替换为 MIT；core / server / worker 不动。

### 5.11 边界与测试门禁

- 新增根级脚本 `scripts/check-client-boundary.mjs`（或扩展 core 的边界脚本）：扫描 api-client / cli / mcp 的 `src`，禁止 import `@queryjudge/core|server|worker|web` 与 `@cloudflare/*`；CI 在 test job 运行。
- api-client 单元测试：路径/query 序列化、认证头、错误映射、超时、token 脱敏、文本/二进制透传、`apiPrefix` 切换、**2xx `text/html` → `unexpected_html`**。
- CLI 单元测试：配置优先级与 0600、参数解析、快照解析与版本拒绝、比较器（总体/单 query/缺失侧/null overall/阈值边界）、前置条件（非 done、自比较、跨项目、快照项目不符）、`per_query` 缺失与 `--overall-only`、退出码、`round wait` 与 `round create --start` 的轮询/超时（注入 clock/fetch）。
- CLI e2e：扩展 `scripts/e2e-mcp.mjs` 或新增 `scripts/e2e-cli.mjs`，对真实运行的 server 验证 `config set/show`、`export metrics`、`baseline save`、`compare`、`round wait` 的失败/超时路径；不纳入 `pnpm -r test`，与现有 e2e 一样手动/预发布运行。
- core 测试：`/v1` 与 `/api` 的行为矩阵（health/setup、裸路径、匿名 401、已认证 404）、`/api` 冻结、`metrics?per_query=1` 的新增字段与缺省不变。
- server 测试：`/v1/does-not-exist` 已认证时不是 SPA、仍为 404。
- web 测试：现有 mock 断言不变；新增一条断言 helper 实际请求 `/v1`。
- mcp 测试：逐工具断言目标资源方法与参数；迁移前后行为等价。

### 5.12 文档

- README：新增“CLI”“API 版本 `/v1`”“npm 包与镜像发布”章节；MCP 章节标注 MIT；给出 CI 回归示例脚本。
- `packages/api-client/README.md`、`packages/cli/README.md`：安装与最小示例。
- `packages/mcp/README.md`：许可与 `/v1` 说明。
- CONTRIBUTING：新增三个包的测试/构建/发布说明与 footer 版本约定。
- CHANGELOG `2.5.0`。

## 6. Rulings（执行阶段可引用）

- **D1**：`/v1` 与 `/api` 由同一 `apiApp` 双挂载；不复制路由、不做路径重写。
- **D2**：`/v1` 与 `/api` 对应用暴露相同语义：匿名未知道路 401、已认证未知道路 404；Node 的 SPA 兜底同时排除 `/api` 与 `/v1`。
- **D3**：`metrics` 的 `per_query` 是可选追加字段；缺省响应不变。
- **D4**：基线 A+B 共用 `MetricSet` 与比较器；快照格式 `queryjudge.baseline/v1`。
- **D5**：`max_drop` 是“可容忍的最大降幅”：`delta >= -max_drop` 通过；单 query 门禁同规则。
- **D6**：api-client 覆盖 CLI+MCP 实际端点，保留受控 `request` 逃生口。
- **D7**：api-client 与 MCP 默认 `/v1`；`QUERYJUDGE_API_PREFIX=/api` 兼容旧服务端。
- **D8**：CLI 除 `@queryjudge/api-client` 外无运行时依赖，bin 只有 `qj`。
- **D9**：MCP 工具面不变，只换传输层与许可；版本 `0.2.0`。
- **D10**：包版本独立于仓库 tag；发布幂等，已存在版本跳过。
- **D11**：发布凭据缺失时跳过并提示，不让 tag 失败（沿用 secrets 模式）。
- **D12**：不引入 OpenAPI/代码生成；类型手写并以测试锁定关键路径。
- **D13**：不做 HTTP 自动重试；CLI 轮询固定间隔，行为可预测。
- **D14**：`compare`/`baseline save` 要求轮次 `done`、同项目、非自比较；违反为退出 2。
- **D15**：服务端缺 `per_query` 时默认退出 3；`--overall-only` 是唯一显式降级开关。
- **D16**：2xx HTML 由 api-client 识别为 `unexpected_html`，不尝试 JSON 解析。
- **D17**：MCP 工具测试允许重写 mock 层，但必须保留每工具的目标端点/参数断言。

## 7. 风险

- **`/v1` 双挂载引入路由匹配差异**：裸路径、未知道路、mount 的中间件作用域都可能与 `/api` 不完全一致；Node 的 SPA 兜底还可能把已认证的 `/v1` 未知路径变成 200 HTML。缓解：core 行为矩阵测试 + server 显式排除 `/v1` + api-client 的 HTML 检测。
- **api-client 类型手写漂移**：响应类型没有生成器保证。缓解：只覆盖实际使用端点、关键端点有契约测试（对着真实 app 的响应断言字段）、类型变更需要改测试。
- **CLI 与旧服务端版本错配**：新客户端默认 `/v1`，2.3.0 服务端没有该前缀，且 metrics 不认 `per_query`。缓解：`unexpected_html` 与缺失 `per_query` 都是显式错误 + 版本提示，`QUERYJUDGE_API_PREFIX` 与 `--overall-only` 是仅有的两个降级开关。
- **发布流首次运行才验证**：本机没有 npm 凭据/GHCR 写入权限。缓解：发布 job 幂等、CI 先 `pnpm publish --dry-run` 验证打包内容与 workspace 依赖改写、Docker 推送只在 tag。
- **MCP 迁移回归**：工具面 51 个工具，任何路径拼错都是行为变化。缓解：每个工具保留端点/参数断言，e2e 覆盖真实链路。
- **快照跨版本兼容**：`format` 版本化；v1 只支持单 k。

## 8. 留给实现者的决定

- 资源方法的具体命名与文件切分（原则：一资源一文件、方法名对应动作）。
- api-client 的 `fetch` 注入类型与超时实现细节（`AbortSignal.timeout` vs 手写 controller）。
- CLI 人类可读输出的具体排版（`export metrics` 的 CSV 列已在 §5.6 定死）。
- GitHub Actions job 的具体依赖图与 `if:` 组合（preflight / test / docker / publish 的先后）。
- e2e smoke 的覆盖深度（是否真的建轮跑完，还是只验证客户端链路）。
- 包 README 的具体文案。
