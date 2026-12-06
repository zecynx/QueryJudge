# P4 客户端与发布流 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `/v1` 变成正式 REST 产品面，交付 `@queryjudge/api-client`、`@queryjudge/cli`、MIT 化的 `@queryjudge/mcp`，并让 `v*` tag 自动发布 npm 包与 GHCR 镜像。

**Architecture:** core 把现有路由收进一个 `apiApp`，同时挂到 `/v1` 与 `/api`；api-client 是唯一 HTTP 客户端与类型来源，CLI 与 MCP 只通过它访问功能；CLI 把“轮次”和“快照文件”归一成同一 `MetricSet` 后比较；发布流复用现有多阶段 Dockerfile 与 CI preflight。

**Tech Stack:** TypeScript 5.9、Node 22（客户端 `>=20`）、Hono 4、pnpm 10、Vitest 4、`node:util` parseArgs、GitHub Actions、GHCR。

**Spec:** `docs/superpowers/specs/2026-12-05-p4-clients-release-design.md`

## Global Constraints

- `/api` 的路径、响应形状、错误码、队列消息体、`ack`/`retry`、cron、demo 行为一字不改。
- core 不得出现 `@cloudflare/`、`c.env.`、`db.batch(`、`.run(sql`、`drizzle-orm/d1`；`unixepoch()` 只允许在 `src/db/dialect.ts`、`src/judging/reuse.ts`、`src/routes/invalidations.ts`。
- 不新增迁移；`packages/core/drizzle` 仍是唯一主 schema/迁移目录。
- Node runtime 依赖只允许 `@hono/node-server`、`better-sqlite3`、`drizzle-orm`、`argon2-wasm-edge`、`@queryjudge/core`。
- api-client / cli / mcp 的 `src` 不得 import `@queryjudge/core|server|worker|web` 或 `@cloudflare/*`。
- api-client 运行时零依赖；CLI 运行时只依赖 api-client 与 Node 内置模块。
- 客户端默认 `apiPrefix = "/v1"`；兼容开关 `QUERYJUDGE_API_PREFIX=/api`。
- api-client / cli 许可 MIT，版本 `0.1.0`；mcp MIT，版本 `0.2.0`；core / server / worker 维持 AGPL。
- 仓库 tag 为 `v2.5.0`（`v2.4.0` 已被 Landing 重定位占用）；包版本独立于 tag；发布幂等（已存在版本跳过）。
- 不做 HTTP 自动重试；CLI 轮询固定间隔。
- 不引入 OpenAPI/代码生成。
- 不新增 core 迁移、不改 Cloudflare Demo 部署路径。
- 每个 task 结束提交一次；最终 `pnpm -r --workspace-concurrency=1 test` 全绿，core/worker/server 的 `tsc --noEmit` 干净。

## Review Focus

1. **旧服务端（2.3.0）**：`/v1` 未知路径可能返回 200 HTML，metrics 会忽略 `per_query`；客户端必须显式失败并提示，绝不静默比较空数据。→ 测试在 Task 3、10。
2. **阈值边界**：回归判定为 `delta <= -max_drop - 1e-9`；`delta` 恰好等于 `-max_drop` 通过，`delta = -max_drop - 1e-9` 失败；浮点误差不能翻转 CI 结果。→ Task 10。
3. **不可比数据**：未 `done`、跨项目、自比较必须拒绝，而不是产出无意义门禁。→ Task 10。
4. **`/v1` 的 SPA 泄漏**：Node 已认证未知 `/v1` 路径不得返回 `index.html`。→ Task 1。
5. **token 卫生**：配置文件 0600、`config show` 脱敏、错误信息不回显 token。→ Task 7。

---

### Task 1: core `/v1` 双挂载 + Node SPA 排除

**Files:**
- Modify: `packages/core/src/runtime/app.ts`
- Modify: `packages/server/src/http/app.ts`
- Test: `packages/core/test/versioned-paths.test.ts` (create)
- Test: `packages/server/test/http.test.ts` (modify)

**Interfaces:**
- Consumes: 现有 `createApp(buildServices)` 签名、`SELF`（`packages/core/test/helpers.ts:186`）、`createHttpApp({ services, staticDir })`、测试内的 `SESSION_COOKIE` 会话种子。
- Produces: `createApiApp(): Hono<AppEnv>`（internal，不导出）；`createApp` 外部签名不变；`/v1/*` 与 `/api/*` 行为一致。

- [ ] **Step 1: 写失败的路径矩阵测试**

`packages/core/test/versioned-paths.test.ts`：

```ts
import { describe, expect, it } from "vitest";
import { SELF } from "./helpers";

const BASE = "http://example.com";

describe("versioned api paths", () => {
  it("serves health and setup status on both prefixes", async () => {
    for (const path of ["/api/health", "/v1/health"]) {
      const res = await SELF.fetch(`${BASE}${path}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    for (const path of ["/api/setup/status", "/v1/setup/status"]) {
      const res = await SELF.fetch(`${BASE}${path}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ needsSetup: true });
    }
  });

  it("keeps bare and unknown paths behind auth on both prefixes", async () => {
    for (const path of ["/api", "/v1", "/api/does-not-exist", "/v1/does-not-exist"]) {
      const res = await SELF.fetch(`${BASE}${path}`);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
  });
});
```

`packages/server/test/http.test.ts` 增加：

```ts
it("keeps authenticated unknown /v1 routes at core's 404 instead of the SPA shell", async () => {
  const res = await app.request("/v1/does-not-exist", {
    headers: { cookie: SESSION_COOKIE },
  });
  expect(res.status).toBe(404);
  expect(await res.text()).not.toContain('<div id="app">');
});

it("serves /v1 health alongside /api", async () => {
  const res = await app.request("/v1/health");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/core test -- versioned-paths && pnpm --filter @queryjudge/server test -- http`
Expected: core 测试因 `/v1` 落到 404 而非 401 失败；server 的 `/v1/does-not-exist` 返回 200 HTML，断言失败。

- [ ] **Step 3: 抽出 `createApiApp` 并双挂载**

`packages/core/src/runtime/app.ts`：把 health/setup 与全部 `app.route(...)` 移入 `function createApiApp(): Hono<AppEnv>`，路径去掉 `/api` 前缀（保持模块相对路径不变）；`createApp` 只保留 `withServices`、`onError`，然后：

```ts
const api = createApiApp();
app.route("/v1", api);
app.route("/api", api);
```

`packages/server/src/http/app.ts` 的 SPA 兜底条件改为：

```ts
const path = c.req.path;
if (path === "/api" || path.startsWith("/api/") || path === "/v1" || path.startsWith("/v1/")) {
  return next();
}
```

- [ ] **Step 4: 确认 GREEN**

Run: `pnpm --filter @queryjudge/core test && pnpm --filter @queryjudge/server test`
Expected: 两个套件全绿；core 现有 `/api` 测试未改断言仍通过。

- [ ] **Step 5: 全量回归 + 提交**

Run: `pnpm -r --workspace-concurrency=1 test`
Expected: core / mcp / web / server / worker 全绿。

```bash
git add packages/core/src/runtime/app.ts packages/core/test/versioned-paths.test.ts \
  packages/server/src/http/app.ts packages/server/test/http.test.ts
git commit -m "feat(core): mount the api under /v1 and /api"
```

---

### Task 2: metrics 的 `per_query=1`

**Files:**
- Modify: `packages/core/src/routes/metrics.ts:133-245`
- Test: `packages/core/test/metrics-api.test.ts` (modify)

**Interfaces:**
- Consumes: metrics 路由现有 fixture（`metrics-api.test.ts` 的 round/query/judgment 构造）、响应字段 `overall.ndcg`。
- Produces: `GET /{api}/rounds/:id/metrics?per_query=1` 追加 `per_query: { query_id, query_text, ndcg: Record<string, number> }[]`；不带参数时无该键。

- [ ] **Step 1: 写失败测试**

在 `metrics-api.test.ts` 的 metrics 描述块内新增：

```ts
it("adds per_query rows only when requested", async () => {
  const plain = await SELF.fetch(`${BASE}/api/rounds/${roundId}/metrics?k=5`);
  const plainBody = await plain.json();
  expect(plainBody).not.toHaveProperty("per_query");

  const res = await SELF.fetch(
    `${BASE}/api/rounds/${roundId}/metrics?k=5&per_query=1`,
  );
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.per_query).toEqual([
    { query_id: "q1", query_text: "red shoes", ndcg: { "5": 0.9508013338940989 } },
    { query_id: "q2", query_text: "blue hat", ndcg: { "5": 0.7098097413968655 } },
  ]);
});
```

（query id/text 用该文件现有 fixture 的实际值；数值按注释里的手算值断言。）

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/core test -- metrics-api`
Expected: FAIL — `per_query` 不存在。

- [ ] **Step 3: 实现可选字段**

在 metrics handler 成功返回处：

```ts
const includePerQuery =
  c.req.query("per_query") === "1" || c.req.query("per_query") === "true";
return c.json({
  ...existing,
  ...(includePerQuery
    ? {
        per_query: metrics.perQuery.map((q) => ({
          query_id: q.queryId,
          query_text: q.queryText,
          ndcg: q.ndcg,
        })),
      }
    : {}),
});
```

- [ ] **Step 4: 确认 GREEN + `/api` 冻结**

Run: `pnpm --filter @queryjudge/core test -- metrics-api && pnpm -r --workspace-concurrency=1 test`
Expected: 全绿；不带 `per_query` 的响应断言（既有测试）未改且通过。

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/routes/metrics.ts packages/core/test/metrics-api.test.ts
git commit -m "feat(core): expose per-query metrics behind per_query"
```

---

### Task 3: `@queryjudge/api-client` 骨架与传输层

**Files:**
- Create: `packages/api-client/package.json`、`tsconfig.json`、`vitest.config.ts`、`LICENSE`、`README.md`
- Create: `packages/api-client/src/index.ts`、`src/transport.ts`、`src/types.ts`
- Create: `packages/api-client/test/transport.test.ts`

**Interfaces:**
- Produces:
```ts
export interface ClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;   // default 10_000
  apiPrefix?: string;   // default "/v1"
  fetch?: typeof fetch;
}
export class ApiError extends Error {
  status: number;
  code: string;
  issues?: unknown;
}
export interface QueryJudgeClient {
  request<T = unknown>(method: string, path: string, opts?: RequestOptions): Promise<T>;
  requestText(method: string, path: string, opts?: RequestOptions): Promise<string>;
  requestBytes(method: string, path: string, opts?: RequestOptions): Promise<Uint8Array>;
}
export function createClient(options: ClientOptions): QueryJudgeClient;
```
- `RequestOptions = { query?: Record<string, string | number | boolean | undefined>; body?: unknown }`。
- `request`/`requestText`/`requestBytes` 在类型注释里标注“low-level escape hatch，不属于兼容承诺；业务代码优先用资源方法”。

- [ ] **Step 1: 建包与失败测试**

`package.json`（关键字段）：`name: "@queryjudge/api-client"`、`version: "0.1.0"`、`license: "MIT"`、`private: false`、`type: "module"`、`engines.node: ">=20"`、`main: "./dist/index.js"`、`types: "./dist/index.d.ts"`、`exports: { ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" } }`、`files: ["dist","README.md","LICENSE"]`、`sideEffects: false`、`dependencies: {}`、`devDependencies: { typescript, vitest, "@types/node" }`、`scripts: { build: "tsc", test: "vitest run", prepublishOnly: "pnpm build" }`。`tsconfig.json` extends 根 `tsconfig.base.json`，`outDir: "dist"`、`rootDir: "src"`、`declaration: true`、`noEmit: false`、`types: ["node"]`、`include: ["src"]`。

`test/transport.test.ts`（测试统一从 `../src/index` 导入，避免依赖 dist）断言（用 `vi.stubGlobal("fetch", ...)` + 直接 `createClient`）：

```ts
it("joins apiPrefix, encodes query, and skips undefined", async () => {
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
  const client = createClient({ baseUrl: "https://qj.example///", token: "t", fetch: fetchMock });
  await client.request("GET", "/projects", { query: { page: 2, skip: undefined, q: "a b" } });
  expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects?page=2&q=a+b");
  expect(fetchMock.mock.calls[0][1].headers.authorization).toBe("Bearer t");
});

it("honors apiPrefix", async () => { /* apiPrefix: "/api" → https://qj.example/api/projects */ });

it("maps the worker error envelope", async () => { /* 409 {error:"round_not_draft"} → ApiError(409,"round_not_draft") */ });

it("falls back for non-JSON errors", async () => { /* 502 "bad gateway" → ApiError(502,"http_502") */ });

it("rejects a 2xx html body as unexpected_html", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response("<!doctype html><div id=app></div>", { status: 200, headers: { "content-type": "text/html" } }),
  );
  const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });
  await expect(client.request("GET", "/rounds/r1/metrics")).rejects.toMatchObject({
    status: 200, code: "unexpected_html",
  });
});

it("redacts the token from transport errors", async () => { /* fetch rejects Error("bad t") → message contains <redacted> */ });

it("returns text and bytes without JSON parsing", async () => { /* requestText/requestBytes */ });
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm install && pnpm --filter @queryjudge/api-client test`
Expected: 模块不存在 / 未实现。

- [ ] **Step 3: 实现传输层**

`src/transport.ts`：

- `normalizeBaseUrl`：去掉尾部 `/`。
- `buildUrl(baseUrl, apiPrefix, path, query)`：`apiPrefix` 归一为前导 `/`、去掉尾部 `/`；`path` 必须以 `/` 开头；`URLSearchParams` 跳过 `undefined`。
- `send`：`AbortSignal.timeout(timeoutMs)`；`content-type: application/json` + `JSON.stringify(body)`（body 存在时）。
- 成功响应：`content-type` 包含 `text/html` → `throw new ApiError(response.status, "unexpected_html", "The server returned HTML; it may predate 2.5.0. Upgrade it or set QUERYJUDGE_API_PREFIX=/api.")`；否则按调用方读取。
- 失败响应：读 text，尝试 JSON `{error, issues}`；否则 `http_<status>`。
- 传输异常：`redactToken`（替换所有 token 出现为 `<redacted>`，字符串与 Error 都处理）。

`src/index.ts` 先只导出 `ApiError`/`createClient`/`ClientOptions`/`RequestOptions`，不挂资源。

- [ ] **Step 4: 确认 GREEN + 构建**

Run: `pnpm --filter @queryjudge/api-client test && pnpm --filter @queryjudge/api-client build`
Expected: 测试全绿；`dist/index.js` 与 `dist/index.d.ts` 生成；`package.json` 的 exports 可解析。

- [ ] **Step 5: 提交**

```bash
git add packages/api-client pnpm-lock.yaml
git commit -m "feat(api-client): add typed transport with versioned prefix"
```

---

### Task 4: api-client 的 CLI 关键资源（rounds / metrics / performance / exports）

**Files:**
- Create: `packages/api-client/src/resources/rounds.ts`、`src/resources/performance.ts`、`src/resources/exports.ts`
- Modify: `packages/api-client/src/index.ts`、`src/types.ts`
- Test: `packages/api-client/test/rounds.test.ts`、`test/exports.test.ts`

**Interfaces:**
- Produces（后续 CLI 任务依赖这些名字）：
```ts
export type RoundStatus = "collecting" | "draft" | "rating" | "arbitrating" | "done";
export interface Round {
  id: string; projectId: string; name: string; status: RoundStatus;
  createdAt: string; pairCounts: Record<string, number>;
  judging?: { mode: string; llm_config_ids: string[]; routing?: unknown };
  query_set?: { id: string; name: string } | null;
}
export interface RoundProgress {
  status: RoundStatus; project_id: string; total: number; pending: number;
  rating: number; arbitration: number; invalidated: number; finalized: number;
  percent: number; reuse: { reused: number; fresh_judged: number; invalidated_pending: number };
  fetch: { total: number; pending: number; success: number; failed: number } | null;
  llm?: { total: number; pending: number; success: number; failed: number } | null;
}
export interface PerQueryMetric { query_id: string; query_text: string; ndcg: Record<string, number> }
export interface RoundMetrics {
  round_id: string; status: RoundStatus; graded_pairs: number; total_pairs: number;
  ks: number[]; gain: string; weight: string; relevance_threshold: number;
  overall: { ndcg: Record<string, number | null>; precision: Record<string, number | null>; mrr: Record<string, number | null> };
  by_category: Record<string, { queries: number; ndcg: Record<string, number | null> }>;
  by_query_type: Record<string, { queries: number; ndcg: Record<string, number | null> }>;
  coverage: Record<string, number>;
  per_query?: PerQueryMetric[];
}
export interface CreateRoundBody {
  name: string; search_source_id?: string; query_set_id?: string; top_n?: number; judging?: unknown;
}
export interface MetricsOptions {
  k?: number[]; gain?: "exp" | "linear"; weight?: "frequency" | "none";
  relevanceThreshold?: number; perQuery?: boolean;
}
// client.rounds
list(projectId: string, query?: { page?: number; page_size?: number }): Promise<unknown>;
get(roundId: string): Promise<Round>;
create(projectId: string, body: CreateRoundBody): Promise<{ round: Round }>;
start(roundId: string): Promise<{ round: Round }>;
progress(roundId: string): Promise<RoundProgress>;
metrics(roundId: string, opts?: MetricsOptions): Promise<RoundMetrics>;
compare(a: string, b: string, opts?: { k?: number }): Promise<unknown>;
// client.performance
get(projectId: string, query?: { from?: string; to?: string; round_id?: string }): Promise<unknown>;
// client.exports
labelsCsv(projectId: string): Promise<Uint8Array>;
performanceCsv(projectId: string, query?: { from?: string; to?: string; round_id?: string }): Promise<Uint8Array>;
projectArchive(projectId: string): Promise<Uint8Array>;
```
- `createClient` 返回对象增加 `rounds`、`performance`、`exports`。
- 三个 export 方法传 `timeoutMs: 300_000`（R12）：导出是流式大响应，10s 默认会中途 abort；其余方法用客户端默认超时。

- [ ] **Step 1: 写失败测试（URL 与字节透传）**

```ts
it("builds round, metrics, and compare URLs", async () => {
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
  const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });
  await client.rounds.metrics("r1", { k: [5, 10], perQuery: true, relevanceThreshold: 2 });
  await client.rounds.compare("a", "b", { k: 10 });
  await client.rounds.start("r1");
  expect(fetchMock.mock.calls[0][0]).toBe(
    "https://qj.example/v1/rounds/r1/metrics?k=5%2C10&relevance_threshold=2&per_query=1",
  );
  expect(fetchMock.mock.calls[1][0]).toBe("https://qj.example/v1/rounds/a/compare/b?k=10");
  expect(fetchMock.mock.calls[2][1].method).toBe("POST");
});

it("passes export bytes through unchanged", async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61]);
  const client = createClient({ baseUrl: "https://qj.example", token: "t", fetch: vi.fn().mockResolvedValue(new Response(bytes)) });
  expect(await client.exports.labelsCsv("p1")).toEqual(bytes);
});
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/api-client test`
Expected: `client.rounds`/`exports` 不存在。

- [ ] **Step 3: 实现资源**

每个方法只拼相对路径并转调 `request`/`requestBytes`；`metrics` 的 query 映射 `perQuery ? 1 : undefined`、`relevance_threshold`；`compare` 的 `k` 默认不传（服务端默认 10）；`labelsCsv` 用 `requestBytes("GET", `/projects/${encodeURIComponent(id)}/labels.csv`, { timeoutMs: 300_000 })`。三个 export 方法都传 `timeoutMs: 300_000`（R12）。

- [ ] **Step 4: 确认 GREEN + 构建**

Run: `pnpm --filter @queryjudge/api-client test && pnpm --filter @queryjudge/api-client build`
Expected: 全绿，类型可解析。

- [ ] **Step 5: 提交**

```bash
git add packages/api-client
git commit -m "feat(api-client): add rounds, performance, and export resources"
```

---

### Task 5: api-client 的 MCP 资源 A（项目 / 查询 / 集合 / 黄金题 / 搜索源 / LLM 配置）

**Files:**
- Create: `packages/api-client/src/resources/projects.ts`、`queries.ts`、`query-sets.ts`、`search-sources.ts`、`golden-tasks.ts`、`llm-configs.ts`
- Modify: `src/index.ts`、`src/types.ts`
- Test: `test/resources-data.test.ts`

**Interfaces:**
- Produces（对应 `packages/mcp/src/tools/operate-data.ts` 的端点）：

```ts
// client.projects: list(), get(projectId)
// client.queries: list(projectId, query?), import(projectId, body)
// client.querySets: list(projectId), get(projectId, setId), create(projectId, body),
//                   preview(projectId, body), update(projectId, setId, body), delete(projectId, setId)
// client.goldenTasks: list(projectId), create(projectId, body), update(projectId, taskId, body)
// client.searchSources: list(projectId), test(projectId, sourceId, body), templates(query?)
// client.llmConfigs: list(projectId), test(projectId, configId, body)
```
- R13：`searchSources.test` / `llmConfigs.test` 的路径参数以真实 MCP 路由为准（`.../search-sources/:sourceId/test`、`.../llm-configs/:configId/test`），本 brief 下方示例中省略 id 的写法是错的。
- `body`/`query` 一律 `unknown` 或具体 `Record<string, unknown>`，原样 JSON 透传；响应为 `unknown`（MCP 工具只透传 JSON，不消费字段）。

- [ ] **Step 1: 写失败测试**

对每个资源至少一个方法断言 method + path + query：

```ts
it("maps data-resource paths", async () => {
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
  const c = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });
  await c.projects.list({ page: 2 });
  await c.queries.list("p1", { limit: 50 });
  await c.querySets.preview("p1", { query_ids: ["q1"] });
  await c.goldenTasks.update("p1", "t1", { active: false });
  await c.searchSources.test("p1", { endpoint: "https://x" });
  await c.llmConfigs.list("p1");
  expect(fetchMock.mock.calls[0][0]).toBe("https://qj.example/v1/projects?page=2");
  expect(fetchMock.mock.calls[1][0]).toBe("https://qj.example/v1/projects/p1/queries?limit=50");
  expect(fetchMock.mock.calls[2][0]).toBe("https://qj.example/v1/projects/p1/query-sets/preview");
  expect(fetchMock.mock.calls[3][0]).toBe("https://qj.example/v1/projects/p1/golden-tasks/t1");
  expect(fetchMock.mock.calls[4][0]).toBe("https://qj.example/v1/projects/p1/search-sources/test");
  expect(fetchMock.mock.calls[5][0]).toBe("https://qj.example/v1/projects/p1/llm-configs");
});
```

（PUT/PATCH/DELETE 的动词从 `operate-data.ts` 原样复制；plan 不重写业务语义。）

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/api-client test -- resources-data`
Expected: 资源不存在。

- [ ] **Step 3: 实现资源**

逐方法照抄 `packages/mcp/src/tools/operate-data.ts` 现有的 method/path/query 组合，只去掉 `/api` 前缀；所有路径参数 `encodeURIComponent`。

- [ ] **Step 4: 确认 GREEN + 构建**

Run: `pnpm --filter @queryjudge/api-client test && pnpm --filter @queryjudge/api-client build`

- [ ] **Step 5: 提交**

```bash
git add packages/api-client
git commit -m "feat(api-client): add project and data resources"
```

---

### Task 6: api-client 的 MCP 资源 B（轮次操作 / 指标 / 判定 / 参与 / 审计）

**Files:**
- Create: `packages/api-client/src/resources/round-ops.ts`、`analysis.ts`、`participation.ts`
- Modify: `src/resources/rounds.ts`、`src/index.ts`、`src/types.ts`
- Test: `test/resources-rounds.test.ts`、`test/resources-participation.test.ts`

**Interfaces:**
- Produces（对应 `packages/mcp/src/tools/operate-rounds.ts`、`analysis.ts`、`participate.ts`）：

```ts
// client.rounds 追加:
importResults(roundId, body), retryFetch(roundId), retryAnnotate(roundId),
fallbackToHuman(roundId), invalidations(roundId), resolveInvalidations(roundId, body),
resample(roundId, body)
// client.llmCalibrations: run(projectId, configId, body), list(projectId), get(projectId, runId), retry(projectId, runId)
// client.judgments: list(projectId, query?), byRoundQuery(roundId, queryId, query?)
// client.qc: get(roundId, query?)
// client.audit: list(projectId, query?)
// client.exam: start(projectId, body), next(projectId), submit(assignmentId, body)
// client.tasks: next(projectId), submit(assignmentId, body), myAssignments(projectId, query?)
// client.arbitration: next(projectId), submit(pairId, body)
```

- `client.performance.get/csv` 已在 Task 4；`client.exports.labelsCsv` 已在 Task 4。

- [ ] **Step 1: 写失败测试**

```ts
it("maps round operations and analysis paths", async () => {
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
  const c = createClient({ baseUrl: "https://qj.example", token: "t", fetch: fetchMock });
  await c.rounds.importResults("r1", { results: [] });
  await c.rounds.retryFetch("r1");
  await c.rounds.resolveInvalidations("r1", { ids: ["x"] });
  await c.rounds.resample("r1", { k: 1 });
  await c.judgments.byRoundQuery("r1", "q1", { limit: 20 });
  await c.qc.get("r1", { k: [10] });
  await c.audit.list("p1", { limit: 50 });
  await c.llmCalibrations.retry("p1", "run1");
  expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
    "https://qj.example/v1/rounds/r1/import-results",
    "https://qj.example/v1/rounds/r1/fetch/retry",
    "https://qj.example/v1/rounds/r1/invalidations/resolve",
    "https://qj.example/v1/rounds/r1/resample",
    "https://qj.example/v1/rounds/r1/queries/q1/judgments?limit=20",
    "https://qj.example/v1/rounds/r1/qc?k=10",
    "https://qj.example/v1/projects/p1/audit-logs?limit=50",
    "https://qj.example/v1/projects/p1/llm-calibrations/run1/retry",
  ]);
});

it("maps participation paths", async () => {
  /* exam.start/next/submit、tasks.next/submit/myAssignments、arbitration.next/submit
     各断言一次 method + path，从 participate.ts 原样复制 */
});
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/api-client test -- resources-rounds resources-participation`
Expected: 方法不存在。

- [ ] **Step 3: 实现资源**

照抄上述 MCP 工具的 method/path/query；`pathId` 语义改为 `encodeURIComponent`。

- [ ] **Step 4: 确认 GREEN + 构建**

Run: `pnpm --filter @queryjudge/api-client test && pnpm --filter @queryjudge/api-client build`

- [ ] **Step 5: 提交**

```bash
git add packages/api-client
git commit -m "feat(api-client): add analysis and participation resources"
```

---

### Task 7: `@queryjudge/cli` 骨架（配置、参数、入口）

**Files:**
- Create: `packages/cli/package.json`、`tsconfig.json`、`vitest.config.ts`、`LICENSE`、`README.md`
- Create: `packages/cli/src/index.ts`、`src/main.ts`、`src/config.ts`、`src/args.ts`、`src/errors.ts`
- Create: `packages/cli/test/config.test.ts`、`test/args.test.ts`

**Interfaces:**
- Produces:
```ts
export const EXIT_OK = 0, EXIT_REGRESSION = 1, EXIT_USAGE = 2, EXIT_RUNTIME = 3;
export class UsageError extends Error {}
export interface GlobalFlags {
  baseUrl?: string; token?: string; apiPrefix?: string;
  timeoutMs?: number; intervalMs?: number; configPath?: string; json?: boolean;
}
export interface ResolvedConfig {
  baseUrl: string; token: string; apiPrefix: string;
  requestTimeoutMs: number; configPath: string;
}
export function resolveConfig(input: {
  flags: GlobalFlags; env: NodeJS.ProcessEnv; configPath?: string; home?: string;
}): ResolvedConfig;
export function writeConfig(configPath: string, value: { baseUrl: string; token: string; apiPrefix?: string }): void;
export interface CliDeps {
  env: NodeJS.ProcessEnv; stdout: (text: string) => void; stderr: (text: string) => void;
  now: () => number; sleep: (ms: number) => Promise<void>; fetch?: typeof fetch;
  home?: string;
}
export async function main(argv: string[], deps?: Partial<CliDeps>): Promise<number>;
```
- bin `qj` 指向 `dist/index.js`；`src/index.ts` 首行 `#!/usr/bin/env node`，调用 `main(process.argv.slice(2))` 后设 `process.exitCode`。
- 配置优先级：flags > `QUERYJUDGE_BASE_URL`/`QUERYJUDGE_API_TOKEN`/`QUERYJUDGE_API_PREFIX`/`QUERYJUDGE_TIMEOUT_MS` > 文件。

- [ ] **Step 1: 建包与失败测试**

`package.json`：`name: "@queryjudge/cli"`、`version: "0.1.0"`、MIT、`bin: { "qj": "dist/index.js" }`、`dependencies: { "@queryjudge/api-client": "workspace:*" }`、devDeps typescript/vitest/@types/node、scripts `build: "tsc && node -e \"require('node:fs').chmodSync('dist/index.js', 0o755)\""`、`test: "pnpm --filter @queryjudge/api-client build && vitest run"`（保证裸跑 `pnpm -r test` 时依赖产物存在）、`prepublishOnly: "pnpm build"`。

`test/config.test.ts`：

```ts
it("prefers flags over env over file", () => {
  const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
  const path = join(dir, "config.json");
  writeConfig(path, { baseUrl: "https://file", token: "qj_file" });
  const cfg = resolveConfig({
    flags: { baseUrl: "https://flag" },
    env: { QUERYJUDGE_API_TOKEN: "qj_env", QUERYJUDGE_API_PREFIX: "/api" },
    configPath: path,
  });
  expect(cfg.baseUrl).toBe("https://flag");
  expect(cfg.token).toBe("qj_env");
  expect(cfg.apiPrefix).toBe("/api");
  expect(cfg.requestTimeoutMs).toBe(10_000);
});

it("writes a 0600 config file", () => {
  const dir = mkdtempSync(join(tmpdir(), "qj-cli-"));
  const path = join(dir, "config.json");
  writeConfig(path, { baseUrl: "https://qj", token: "qj_x" });
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

it("rejects a missing url or token with a usage error", () => { /* UsageError */ });
```

`test/args.test.ts`：断言 `main(["config","show"], deps)` 输出中 token 只出现末 4 位、`main(["nope"], deps) === EXIT_USAGE`、`--help` 返回 0。

- [ ] **Step 2: 确认 RED**

Run: `pnpm install && pnpm --filter @queryjudge/cli test`
Expected: 模块不存在。

- [ ] **Step 3: 实现骨架**

- `args.ts`：用 `node:util` 的 `parseArgs`，每个子命令一个 options 定义；未知选项抛 `UsageError`；`--help` 打印用法并返回 0。全局 `--timeout`/`--interval` 以**秒**解析（可带小数）后写入 `timeoutMs`/`intervalMs`；`QUERYJUDGE_TIMEOUT_MS` 直接是单请求超时的毫秒值。
- `config.ts`：文件 JSON `{ baseUrl, token, apiPrefix? }`；默认路径 `$XDG_CONFIG_HOME/queryjudge/config.json`，否则 `~/.config/queryjudge/config.json`；`writeConfig` 先写 `*.tmp` 再 `rename`，`writeFileSync(..., { mode: 0o600 })`。
- `main.ts`：解析全局 flags，dispatch `config set|show|path`，其他子命令先返回 `UsageError`（后续 task 填）。
- `errors.ts`：`UsageError`、`RuntimeError`。
- `index.ts`：shebang + `main`。

- [ ] **Step 4: 确认 GREEN + 构建**

Run: `pnpm --filter @queryjudge/cli test && pnpm --filter @queryjudge/cli build && node packages/cli/dist/index.js --version`
Expected: 测试绿；构建后 `dist/index.js` 可执行并输出版本。

- [ ] **Step 5: 提交**

```bash
git add packages/cli pnpm-lock.yaml
git commit -m "feat(cli): add config, argument parsing, and entrypoint"
```

---

### Task 8: CLI 轮次命令（create / start / wait）

**Files:**
- Create: `packages/cli/src/commands/rounds.ts`、`src/poll.ts`
- Modify: `src/main.ts`
- Test: `test/rounds.test.ts`

**Interfaces:**
- Consumes: `QueryJudgeClient.rounds`（Task 4）、`ResolvedConfig`、`CliDeps`。
- Produces:
```ts
export interface PollOptions<T> {
  read: () => Promise<T>; isDone: (value: T) => boolean; describe: (value: T) => string;
  timeoutMs: number; intervalMs: number; now: () => number;
  sleep: (ms: number) => Promise<void>;
}
export async function pollUntil<T>(opts: PollOptions<T>): Promise<T>;
```
- 命令：`round create --project <id> --name <name> [--search-source] [--query-set] [--top-n] [--judging <json>] [--start] [--wait]`、`round start <id>`、`round wait <id>`。

- [ ] **Step 1: 写失败测试**

用假 client（`rounds.create/start/get` 记录调用）与假的 `now`/`sleep`（`sleep` 推进虚拟时间）：

```ts
it("creates, waits for draft, starts, then waits for done", async () => {
  const calls: string[] = [];
  let started = false;
  const client = fakeClient({
    create: async (projectId, body) => {
      calls.push(`create:${projectId}:${body.name}`);
      return { round: round("r1", "collecting") };
    },
    get: async () => round("r1", started ? "done" : "draft"),
    start: async (id) => {
      started = true;
      calls.push(`start:${id}`);
      return { round: round(id, "rating") };
    },
  });
  const code = await run(
    ["round", "create", "--project", "p1", "--name", "n", "--search-source", "s1", "--start", "--wait"],
    deps(client),
  );
  expect(code).toBe(EXIT_OK);
  expect(calls).toEqual(["create:p1:n", "start:r1"]);
});

it("times out with the last status and exit 3", async () => { /* get 永远 rating，虚拟时间超过 timeout */ });

it("refuses to wait on a draft round and points at round start", async () => {
  const code = await run(["round","wait","r1"], deps(fakeClient({ get: async () => round("r1","draft") })));
  expect(code).toBe(EXIT_RUNTIME);
  expect(errors.join("")).toContain("qj round start r1");
});
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/cli test -- rounds`
Expected: 命令未实现 / dispatch 返回 usage。

- [ ] **Step 3: 实现**

- `pollUntil`：循环 `read()` → `isDone` → 检查 `now() >= deadline`（超时抛 `RuntimeError`，带 `describe(last)`）→ `sleep(intervalMs)`。
- `round create`：POST；有 `--start` 且状态为 `collecting` 时轮询到 `draft`（同 deadline），再 POST start；`--wait` 复用 `pollUntil` 等 `done`；`collecting`/`draft` 在纯 `wait` 下立即 `RuntimeError`。
- `--judging` 解析为 JSON，解析失败 → `UsageError`。
- 输出：默认 `round <id> <status>`；`--json` 输出 `{ "round_id": ..., "status": ... }`。

- [ ] **Step 4: 确认 GREEN + 构建**

Run: `pnpm --filter @queryjudge/cli test && pnpm --filter @queryjudge/cli build`

- [ ] **Step 5: 提交**

```bash
git add packages/cli
git commit -m "feat(cli): add round create, start, and wait commands"
```

---

### Task 9: CLI 导出命令

**Files:**
- Create: `packages/cli/src/commands/export.ts`、`src/format.ts`
- Modify: `src/main.ts`
- Test: `test/export.test.ts`

**Interfaces:**
- Consumes: `client.rounds.metrics`、`client.performance.get`、`client.exports.*`。
- Produces: `export metrics|labels|performance|project`；`-o` 文件或 `-`；`--format json|csv`。

- [ ] **Step 1: 写失败测试**

```ts
it("writes labels.csv bytes unchanged, including the BOM", async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x2c, 0x62, 0x0a]);
  const out = join(tmpdir(), `labels-${Date.now()}.csv`);
  const code = await run(["export","labels","--project","p1","-o",out], deps(fakeClient({
    exports: { labelsCsv: async () => bytes },
  })));
  expect(code).toBe(EXIT_OK);
  expect(new Uint8Array(readFileSync(out))).toEqual(bytes);
});

it("formats metrics csv as header, per-query rows, then OVERALL", async () => {
  /* metrics 返回 overall.ndcg["10"]=0.8，per_query=[{q1,"red shoes",{"10":0.9}}]
     期望：
     query_id,query_text,ndcg_at_k
     q1,red shoes,0.900
     OVERALL,,0.800
  */
});

it("accepts only a single --k for metrics export", () => {
  /* --k 5,10 → UsageError（CSV 只有一个 ndcg_at_k 列） */
});
it("writes binary project archives to stdout with -o -", async () => { /* bytes 相等 */ });
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/cli test -- export`

- [ ] **Step 3: 实现**

- `export metrics`：`--k` 只接受单个正整数（默认 10），请求 `k: [k]`、`perQuery: true`；JSON 原样；CSV 用 `csvCell` 等价实现（逗号/引号/换行加引号、公式前缀 `'`）；数值 `toFixed(3)`；末行 `OVERALL,,<overall>`。CSV 缺少 `per_query` 或请求的 k 时退出 3（R17）；JSON 不强制。
- `export performance`：`--format csv` 用 `exports.performanceCsv` 字节透传；`json` 用 `performance.get`。
- `export labels`：字节透传；未给 `-o` 时写 `labels.csv`（R16）。
- `export project`：字节透传；未给 `-o` 时写 `export.tar.gz`（R16）。
- `-o` 缺省：文本写 stdout；二进制写默认文件名；`-o -` 写 stdout。文件写入用同目录临时文件 + rename，失败退出 2。

- [ ] **Step 4: 确认 GREEN + 构建**

Run: `pnpm --filter @queryjudge/cli test && pnpm --filter @queryjudge/cli build`

- [ ] **Step 5: 提交**

```bash
git add packages/cli
git commit -m "feat(cli): add metrics, labels, performance, and project exports"
```

---

### Task 10: CLI 基线快照与比较

**Files:**
- Create: `packages/cli/src/compare.ts`、`src/commands/baseline.ts`、`src/commands/compare.ts`
- Modify: `src/main.ts`
- Test: `test/compare.test.ts`、`test/baseline.test.ts`

**Interfaces:**
- Produces：
```ts
export const BASELINE_FORMAT = "queryjudge.baseline/v1";
export interface BaselineSnapshot {
  format: typeof BASELINE_FORMAT; created_at: string; project_id: string;
  round_id: string; round_name: string; round_status: RoundStatus;
  k: number; gain: string; weight: string; relevance_threshold: number;
  overall_ndcg_at_k: number | null;
  per_query: { query_id: string; query_text: string; ndcg_at_k: number }[];
}
export interface MetricSet {
  k: number; overall: number | null;
  perQuery: Map<string, { queryText: string; ndcgAtK: number }>;
}
export interface CompareThresholds { maxDrop: number; maxQueryDrop: number | null }
export interface Comparison {
  format: "queryjudge.comparison/v1"; k: number;
  baseline: { source: "round" | "file"; round_id: string; overall_ndcg_at_k: number | null };
  current: { round_id: string; overall_ndcg_at_k: number | null };
  overall_delta: number | null;
  thresholds: { max_drop: number; max_query_drop: number | null };
  regressions: { query_id: string; query_text: string; baseline: number; current: number; delta: number }[];
  shared_queries: number; per_query_included: boolean; pass: boolean;
}
export function compareMetricSets(baseline: MetricSet, current: MetricSet, t: CompareThresholds): Comparison;
```
- 命令：`baseline save <round> -o <file>`、`compare <round> (--baseline-round <id> | --baseline <file>)`。

- [ ] **Step 1: 写失败测试（纯比较器 + 前置条件）**

```ts
const EPS = 1e-9; // 实现必须用同一容差

it("passes exactly at the tolerated drop", () => {
  const r = compareMetricSets(set(0.8), set(0.78), { maxDrop: 0.02, maxQueryDrop: null });
  expect(r.overall_delta).toBeCloseTo(-0.02, 10);
  expect(r.pass).toBe(true);
});

it("fails just past the tolerated drop", () => {
  expect(compareMetricSets(set(0.8), set(0.779), { maxDrop: 0.02, maxQueryDrop: null }).pass).toBe(false);
});

it("fails only on shared queries when maxQueryDrop is on", () => {
  const baseline = set(0.8, { q1: 0.9, q2: 0.8 });
  const current = set(0.8, { q1: 0.7, q3: 0.1 });
  const r = compareMetricSets(baseline, current, { maxDrop: 0.02, maxQueryDrop: 0.1 });
  expect(r.regressions.map((x) => x.query_id)).toEqual(["q1"]);
  expect(r.shared_queries).toBe(1);
});

it("refuses to compare a round with itself / a different project / a non-done round", async () => {
  /* main(["compare","r1","--baseline-round","r1"], deps) → EXIT_USAGE
     两轮 projectId 不同 → EXIT_USAGE
     rounds.get 返回 rating → EXIT_USAGE，stderr 含 "qj round wait" */
});

it("fails loudly when metrics lack per_query, unless --overall-only", async () => {
  /* metrics 无 per_query → EXIT_RUNTIME，stderr 含版本提示
     --overall-only → 正常比较，per_query_included=false */
});

it("rejects a snapshot whose settings conflict with explicit flags", async () => {
  /* 快照 k=10，命令 --k 5 → EXIT_USAGE */
});

it("rejects an unknown snapshot format", () => { /* EXIT_USAGE */ });
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/cli test -- compare baseline`
Expected: 命令未实现。

- [ ] **Step 3: 实现**

- `compareMetricSets`：delta 用 `current - baseline`；回归判定 `delta <= -maxDrop - EPS`；单 query 判定 `delta <= -maxQueryDrop - EPS`（恰好 `-maxDrop` / `-maxQueryDrop` 通过，再低一个 `EPS` 即失败）；缺失侧为 null 且不计入 regression；`shared_queries` 只数两侧都有值的 query。
- `baseline save`：`rounds.get` → 必须 `done`；`rounds.metrics(id, { k, gain, weight, relevanceThreshold, perQuery: true })`；缺 `per_query` → `RuntimeError`；用响应实际值写快照（原子写，非 0600 不要求但默认 0644）；`-o -` 输出 JSON。
- `compare`：`--baseline-round` 时读两轮 `get`（done、同项目、非自比较）再取两份 metrics；`--baseline file` 时校验 `format`、`project_id` 与当前轮一致、`round_id` 不同于当前轮、显式设置冲突；`--overall-only` 时请求不带 `perQuery` 且跳过单 query 门禁（与 `--max-query-drop` 同时出现 → `UsageError`）。
- 输出 `--json` 为 `Comparison`；人类可读打印 `baseline → current`、delta、回归列表；退出 `pass ? 0 : 1`。

- [ ] **Step 4: 确认 GREEN + 构建**

Run: `pnpm --filter @queryjudge/cli test && pnpm --filter @queryjudge/cli build`

- [ ] **Step 5: 提交**

```bash
git add packages/cli
git commit -m "feat(cli): add baseline snapshots and regression comparison"
```

---

### Task 11: MCP 迁移到 api-client + MIT

**Files:**
- Modify: `packages/mcp/package.json`、`packages/mcp/LICENSE`、`packages/mcp/README.md`
- Modify: `packages/mcp/src/config.ts`、`src/client.ts`、`src/tools/*.ts`、`src/ToolDef` 相关 import
- Modify: `packages/mcp/test/*.test.ts`、`scripts/e2e-mcp.mjs`
- Test: 现有 8 个测试文件改造后全绿

**Interfaces:**
- Consumes: `createClient`、`ApiError` 与 Task 4–6 的全部资源方法。
- Produces: `McpConfig` 增加 `apiPrefix: string`（默认 `/v1`，`QUERYJUDGE_API_PREFIX` 覆盖）；`src/client.ts` 变为重导出：
```ts
export { ApiError } from "@queryjudge/api-client";
export type { QueryJudgeClient as ApiClient } from "@queryjudge/api-client";
```

- [ ] **Step 1: 更新包元数据与测试写法**

- `package.json`：`license: "MIT"`、`version: "0.2.0"`、`dependencies` 增加 `"@queryjudge/api-client": "workspace:*"`；`test` 脚本改为 `"pnpm --filter @queryjudge/api-client build && vitest run"`（保证裸跑 `pnpm -r test` 时依赖产物存在）。
- `LICENSE` 换成 MIT 文本。
- 工具测试的 fake 从 `{ request: vi.fn() }` 改为资源方法 stub（例如 `rounds: { metrics: vi.fn() }`），每个工具测试断言“调用了正确的资源方法与参数”（round id、query、body）。

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/mcp test`
Expected: 工具仍调用 `client.request`，新 fake 下失败。

- [ ] **Step 3: 迁移工具与配置**

- `config.ts`：解析 `QUERYJUDGE_API_PREFIX`（默认 `/v1`）；配置错误提示补充该变量。
- `server.ts`：`createClient({ baseUrl, token, timeoutMs, apiPrefix })`。
- 每个工具把 `client.request("GET", "/api/...")` 换成 Task 4–6 的方法；query 过滤（`pickQuery`）保留在工具层，保证传给资源方法的 query 与今天一致。
- `result.ts` 不变。

- [ ] **Step 4: 适配 e2e 并确认 GREEN**

更新 `scripts/e2e-mcp.mjs` 中 MCP 启动环境（无需改路径；新 MCP 默认 `/v1`），运行：

```bash
pnpm --filter @queryjudge/mcp test
pnpm --filter @queryjudge/mcp build
pnpm e2e:mcp
```

Expected: mcp 套件全绿；e2e 全链路通过（真实 worker + stdio MCP）。

- [ ] **Step 5: 提交**

```bash
git add packages/mcp scripts/e2e-mcp.mjs pnpm-lock.yaml
git commit -m "feat(mcp): migrate to api-client and relicense as MIT"
```

---

### Task 12: Web 切换到 `/v1`

**Files:**
- Modify: `packages/web/src/api/client.ts`
- Modify: `packages/web/src/pages/PerformancePage.vue:135`
- Modify: `packages/web/vite.config.ts`
- Test: `packages/web/src/api/client.test.ts` (create if absent)

**Interfaces:**
- Consumes: Task 1 的 `/v1` 双挂载。
- Produces: `api()` 对外签名不变；内部把 `/api/` 前缀替换为 `/v1/`。

- [ ] **Step 1: 写失败测试**

```ts
it("sends api() calls to /v1 while keeping the caller-facing path", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
  vi.stubGlobal("fetch", fetchMock);
  await api("/api/projects");
  expect(fetchMock.mock.calls[0][0]).toBe("/v1/projects");
});
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter web test -- api/client`
Expected: fetch 收到 `/api/projects`。

- [ ] **Step 3: 实现**

```ts
const versioned =
  path === "/api" ? "/v1" : path.startsWith("/api/") ? `/v1/${path.slice("/api/".length)}` : path;
```

`PerformancePage.vue` 的直接 `fetch` 改为 `/v1/projects/.../performance.csv`。`vite.config.ts` 的 `server.proxy` 同时转发 `/api` 与 `/v1`（同一个 `http://localhost:8787`），否则 `pnpm dev` 下 `/v1/*` 会落到 Vite 的 SPA。

- [ ] **Step 4: 确认 GREEN**

Run: `pnpm --filter web test && pnpm --filter web build`
Expected: 全绿；现有 mock 断言（断言 `api` 收到 `/api/...`）不需要改。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/api/client.ts packages/web/src/api/client.test.ts packages/web/src/pages/PerformancePage.vue
git commit -m "feat(web): call the versioned /v1 api"
```

---

### Task 13: 客户端边界门禁与发布流

**Files:**
- Create: `scripts/check-client-boundary.mjs`
- Modify: `package.json`（脚本）
- Modify: `.github/workflows/ci.yml`
- Test: 本地运行边界脚本 + YAML 解析 + `npm publish --dry-run`

**Interfaces:**
- Produces: `pnpm check:client-boundary`；CI `test` job 增加该步骤；tag 时 `publish-npm` 与 Docker 推送。

- [ ] **Step 1: 写边界脚本并确认当前通过**

脚本扫描 `packages/api-client/src`、`packages/cli/src`、`packages/mcp/src` 的 `.ts`，命中以下任一条即失败并打印 `file:line: rule`：

- `from "@queryjudge/core` / `@queryjudge/server` / `@queryjudge/worker` / `@queryjudge/web`
- `@cloudflare/`

同时扫描这三个包的 `package.json` 的 `dependencies`/`devDependencies`/`peerDependencies`，禁止 `@queryjudge/core` / `@queryjudge/server` / `@queryjudge/worker` / `@queryjudge/web`（`@queryjudge/api-client` 允许）。

根 `package.json` 增加 `"check:client-boundary": "node scripts/check-client-boundary.mjs"`。

Run: `pnpm check:client-boundary`
Expected: `client boundary check passed`。

- [ ] **Step 2: 验证包内容（不发布）**

```bash
pnpm --filter @queryjudge/api-client build
pnpm --filter @queryjudge/cli build
pnpm --filter @queryjudge/mcp build
pnpm --filter @queryjudge/api-client publish --dry-run --access public --no-git-checks
pnpm --filter @queryjudge/cli publish --dry-run --access public --no-git-checks
pnpm --filter @queryjudge/mcp publish --dry-run --access public --no-git-checks
```

Expected: 三份清单只含预期文件；mcp 的 `@queryjudge/api-client` 依赖在清单里被改写为 `0.1.0`（不是 `workspace:*`）。用 `pnpm publish`（不是 `npm publish`）正是为了这个改写。

- [ ] **Step 3: 扩展 CI**

`test` job：在边界检查之后增加 `run: pnpm check:client-boundary`。

新增 `publish-npm` job：

```yaml
publish-npm:
  if: startsWith(github.ref, 'refs/tags/')
  needs: preflight
  runs-on: ubuntu-latest
  permissions:
    contents: read
  steps:
    - uses: actions/checkout@v4
    - uses: pnpm/action-setup@v4
    - uses: actions/setup-node@v4
      with: { node-version: 22, cache: pnpm, registry-url: 'https://registry.npmjs.org' }
    - run: pnpm install --frozen-lockfile
    - run: pnpm --filter @queryjudge/api-client build && pnpm --filter @queryjudge/cli build && pnpm --filter @queryjudge/mcp build
    - name: Publish changed versions
      env:
        NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
      run: |
        if [ -z "$NODE_AUTH_TOKEN" ]; then
          echo "NPM_TOKEN is not configured; skipping npm publish."
          exit 0
        fi
        publish_if_new() {
          name="$1"
          version=$(node -p "require('./$2/package.json').version")
          if npm view "$name@$version" version >/dev/null 2>&1; then
            echo "skip $name@$version (already published)"
          else
            pnpm --filter "$name" publish --access public --no-git-checks
          fi
        }
        publish_if_new @queryjudge/api-client packages/api-client
        publish_if_new @queryjudge/cli packages/cli
        publish_if_new @queryjudge/mcp packages/mcp
```

`docker` job：保留现有构建与健康检查，并把健康检查扩到 `/v1/health`；tag 时增加 GHCR 登录与推送。job 级加：

```yaml
  docker:
    needs: [preflight]
    if: >-
      always() && !cancelled() &&
      (
        !startsWith(github.ref, 'refs/tags/') ||
        needs.preflight.result == 'success'
      )
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
```

（非 tag 时 preflight 被跳过，`!tag` 为真，docker job 照常运行；tag 时只有 preflight 成功才构建/推送。）

健康检查追加一行：

```bash
curl -fsS http://localhost:3000/v1/health
```

推送步骤追加在现有清理步骤之前，沿用本地镜像名 `queryjudge:ci`：

```yaml
    - name: Push image (tag only)
      if: startsWith(github.ref, 'refs/tags/')
      run: |
        VERSION="${GITHUB_REF_NAME#v}"
        MINOR="${VERSION%.*}"
        echo "${{ github.token }}" | docker login ghcr.io -u "${{ github.actor }}" --password-stdin
        for tag in "$VERSION" "$MINOR" latest; do
          docker tag queryjudge:ci "ghcr.io/${{ github.repository_owner }}/queryjudge:$tag"
          docker push "ghcr.io/${{ github.repository_owner }}/queryjudge:$tag"
        done
```

- [ ] **Step 4: 本地验证配置**

Run:
```bash
ruby -ryaml -e "YAML.load_file('.github/workflows/ci.yml'); puts 'yaml ok'"
pnpm check:client-boundary
```
Expected: `yaml ok`；边界通过。

- [ ] **Step 5: 提交**

```bash
git add scripts/check-client-boundary.mjs package.json .github/workflows/ci.yml
git commit -m "ci: gate client imports and publish clients on tags"
```

---

### Task 14: 文档、CHANGELOG 2.5.0 与终验

**Files:**
- Modify: `CHANGELOG.md`、`README.md`、`CONTRIBUTING.md`
- Modify: `packages/api-client/README.md`、`packages/cli/README.md`、`packages/mcp/README.md`
- Modify: `scripts/e2e-mcp.mjs`（追加 CLI smoke）

**Interfaces:**
- Consumes: 前 13 个 task 的全部产物。

- [ ] **Step 1: 写文档**

- `README.md`：新增“API 版本（`/v1` 与 `/api` 别名）”“CLI”“npm 包与镜像发布”三节；MCP 章节标注 MIT；给一段 CI 回归示例：

```bash
qj round create --project "$PROJECT" --name "ci-$GITHUB_SHA" \
  --search-source "$SOURCE" --query-set "$SET" --start --wait
qj compare "$ROUND" --baseline ci-baseline.json --max-drop 0.02
```

- `packages/cli/README.md`：安装、`config set`、六个命令的示例与退出码表。
- `packages/api-client/README.md`：`createClient`、`apiPrefix`、错误模型。
- `packages/mcp/README.md`：MIT、`QUERYJUDGE_API_PREFIX`、旧服务端说明。
- `CONTRIBUTING.md`：新增三个包的测试/构建/发布说明；写明 `pnpm publish` 会改写 `workspace:*`。
- `CHANGELOG.md`：新增 `## [2.5.0] - 2026-12-06`，列出 `/v1`、api-client、CLI、MCP MIT、`per_query`、发布流（`2.4.0` 已由 Landing 重定位占用，不合并）。

- [ ] **Step 2: 追加 CLI e2e smoke**

在 `scripts/e2e-mcp.mjs` 的 analysis 之后追加（复用该脚本已有的 base URL、管理员 token、round id 与临时目录；下面的变量名是行为清单，按脚本现有命名调整；`run` 用现有 `spawnSync` 风格实现并断言退出码）：

```js
// CLI smoke: config -> export metrics -> baseline save -> compare (pass) -> tampered compare (fail)
const cli = join(ROOT, "packages", "cli", "dist", "index.js");
const cliHome = mkdtempSync(join(tmpdir(), "qj-cli-home-"));
run("node", [cli, "config", "set", "--url", baseUrl, "--token", adminToken], { env: { ...process.env, HOME: cliHome } });
run("node", [cli, "export", "metrics", roundId, "--json"], { env: { ...process.env, HOME: cliHome } });
run("node", [cli, "baseline", "save", roundId, "-o", baselineFile], { env: { ...process.env, HOME: cliHome } });
run("node", [cli, "compare", roundId, "--baseline", baselineFile], { env: { ...process.env, HOME: cliHome } });
// tamper overall_ndcg_at_k upward, expect exit 1
```

（`run` 用现有脚本的 `spawnSync` 风格实现，断言退出码；临时目录清理放进现有 cleanup。）

- [ ] **Step 3: 全量终验**

```bash
pnpm install --frozen-lockfile
pnpm -r --workspace-concurrency=1 test
pnpm --filter @queryjudge/core exec tsc --noEmit
pnpm --filter worker exec tsc --noEmit
pnpm --filter @queryjudge/server exec tsc --noEmit
pnpm --filter @queryjudge/api-client build
pnpm --filter @queryjudge/cli build
pnpm --filter @queryjudge/mcp build
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
pnpm check:client-boundary
pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
pnpm --filter worker exec wrangler deploy --dry-run --outdir "$TMPDIR/wrangler-p4-final"
```

Expected: 全绿；测试数量 = 现有 1552 + 新增；17 个迁移；dry-run 成功。

- [ ] **Step 4: 部署布局 smoke**

```bash
OUT=$(mktemp -d)
pnpm --filter web build
pnpm --filter @queryjudge/server build
pnpm --filter @queryjudge/server deploy --legacy --prod "$OUT"
cp -R packages/core/drizzle "$OUT/drizzle" && cp -R packages/web/dist "$OUT/public"
(cd "$OUT" && PORT=3100 DATABASE_PATH="$OUT/data/qj.db" MIGRATIONS_DIR="$OUT/drizzle" \
  STATIC_DIR="$OUT/public" CREDENTIAL_KEY=$(openssl rand -hex 32) node dist/server.mjs) &
# curl /api/health、/v1/health、/ 后 kill
```

Expected: 两个 health 都返回 `{"ok":true}`，首页命中 `#app`。

- [ ] **Step 5: 提交**

```bash
git add CHANGELOG.md README.md CONTRIBUTING.md packages/api-client/README.md \
  packages/cli/README.md packages/mcp/README.md scripts/e2e-mcp.mjs
git commit -m "docs: release 2.5.0 with clients and versioned api"
```
