# M9b MCP 包（@queryjudge/mcp）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增 `packages/mcp`——stdio MCP server（npm 包 `@queryjudge/mcp`），把 Worker 既有 REST API 包装成三组 51 个工具，让 Agent 工具能操作测评、参与测评、分析数据。

**Architecture:** 纯 HTTP 客户端（禁止 import worker 代码、禁止直连 D1/KV）：`config`（env）→ `ApiClient`（fetch 封装 + 错误包络映射）→ 表驱动 `ToolDef[]`（name/description/zod schema/handler）→ `McpServer.registerTool` + stdio transport。一工具对一端点，不发明新业务语义。

**Tech Stack:** `@modelcontextprotocol/sdk` ^1.x（zod v3 raw shape 注册工具）；zod ^3.25；TypeScript ^5.9（NodeNext，tsc 构建到 dist）；vitest ^4（node 环境 + mock fetch）。

**Spec:** [docs/superpowers/specs/2026-12-02-open-mcp-design.md](../specs/2026-12-02-open-mcp-design.md) §5.2、§6、§7；端点契约以 `packages/worker/src/routes/*.ts` 与各路由 zod schema 为唯一权威。

## Global Constraints

- Node >= 20、pnpm 10；包测试 `pnpm --filter @queryjudge/mcp test`；全仓 `pnpm -r test` 必须保持绿。
- **MCP 包禁止 import `worker`/`web` 的任何代码**；与 Worker 的唯一契约是 HTTP。
- 工具数量与命名以本计划四个工具表为唯一权威（参与 8 + 操作 A 18 + 操作 B 16 + 分析 9 = **51**）；一工具对一端点。
- zod 用 **v3**（`zod@^3.25.76`，SDK peer 兼容）；worker 的 zod v4 与本包无关。
- token 只从 env 读，不写盘、不日志；`QUERYJUDGE_API_TOKEN` 永不打印。
- 错误统一映射：Worker `{error, issues?}` → MCP `isError` 结果，文本含 error 码；不吞、不包装成第二套语义。
- 提交信息：conventional commits 带 scope（`feat(mcp): …` / `docs: …`）。
- SDK import 路径以安装的 1.x 版本 `exports` 为准（本计划写的是 1.x 通行路径，安装后先核对再写码）。

## Review Focus

1. **401/403/超时/网络错误** → 工具返回 `isError` 结果（含 error 码），进程不崩、后续调用不受影响。测试在 Task 1。
2. **超大响应**（labels.csv、长判定列表）→ >256KB 截断并附 `truncated: true` 标记，不撑爆 Agent 上下文。测试在 Task 1。
3. **特殊字符查询文本**（含 `"`、`\`、换行、emoji）经 import body 原样透传——client 只 `JSON.stringify`，不做任何转义/截断请求体的处理。测试在 Task 3。
4. **CSV 端点**（labels.csv / performance.csv）→ 以 text 原文返回，绝不 `JSON.parse`。测试在 Task 5。
5. **缺 env 启动**：`QUERYJUDGE_BASE_URL`/`QUERYJUDGE_API_TOKEN` 缺失 → 退出码非 0，stderr 打印各 Agent 工具配置示例（且示例中 token 为占位符非真值）。测试在 Task 6。

---

### Task 1: 包骨架 + config + ApiClient + 结果序列化

**Files:**
- Create: `packages/mcp/package.json`、`packages/mcp/tsconfig.json`
- Create: `packages/mcp/src/config.ts`、`packages/mcp/src/client.ts`、`packages/mcp/src/result.ts`
- Test: `packages/mcp/test/client.test.ts`、`packages/mcp/test/result.test.ts`

**Interfaces:**
- Produces（全部后续任务依赖）:
  ```ts
  // src/config.ts
  export interface McpConfig { baseUrl: string; token: string; timeoutMs: number }
  export function loadConfig(env: NodeJS.ProcessEnv): McpConfig;
  // QUERYJUDGE_BASE_URL（去尾斜杠，必填）、QUERYJUDGE_API_TOKEN（必填）、
  // QUERYJUDGE_TIMEOUT_MS（默认 10000，正整数）；缺失/非法 → throw Error(含配置示例的多行文本)

  // src/client.ts
  export class ApiError extends Error {
    constructor(public readonly status: number, public readonly code: string, public readonly issues?: unknown)
  }
  export class ApiClient {
    constructor(cfg: McpConfig)
    request<T = unknown>(method: string, path: string,
      opts?: { query?: Record<string, string | number | boolean | undefined>; body?: unknown }): Promise<T>
    requestText(method: string, path: string,
      opts?: { query?: Record<string, string | number | boolean | undefined> }): Promise<string>
  }
  // path 以 "/" 开头拼 baseUrl；query 经 URLSearchParams（跳过 undefined）；
  // body JSON.stringify + content-type；Authorization: Bearer <token>；
  // AbortSignal.timeout(timeoutMs)；非 2xx：JSON body 含 string error → ApiError(status, error, issues)，
  // 否则 ApiError(status, `http_${status}`)；fetch reject/超时 → 原样抛出（由 result.ts 归类）

  // src/result.ts
  export const MAX_RESULT_BYTES = 256 * 1024;
  export function toToolResult(data: unknown): { content: [{ type: "text"; text: string }] };
  // string 原样；其余 JSON.stringify(…, null, 2)；超 MAX_RESULT_BYTES → 截断 + "\n…[truncated: true]"
  export function toErrorResult(err: unknown): { isError: true; content: [{ type: "text"; text: string }] };
  // ApiError → `error: <code> (HTTP <status>)`（有 issues 附 JSON）；TimeoutError → `error: timeout`；
  // 其他 → `error: network_error: <message>`
  ```

`package.json`：`name: "@queryjudge/mcp"`、`version: "0.1.0"`、`type: "module"`、`bin: {"queryjudge-mcp": "dist/index.js"}`、`files: ["dist"]`、`engines: {node: ">=20"}`、scripts `{build: "tsc", test: "vitest run", prepublishOnly: "pnpm build"}`、deps `@modelcontextprotocol/sdk ^1.x` + `zod ^3.25.76`、devDeps `typescript ^5.9.3` / `vitest ^4.1.12` / `@types/node`。`tsconfig.json`：`module/moduleResolution: NodeNext`、`target: ES2022`、`outDir: dist`、`strict`、`declaration: false`、`rootDir: src`（test 不进 build：`include: ["src"]`）。

- [ ] **Step 1: 写失败测试**

`test/client.test.ts`（`vi.stubGlobal("fetch", …)` mock）：
1. GET 拼接：baseUrl 尾斜杠被去除；query 跳过 `undefined`、数字/布尔转字符串；
2. POST body 原样 `JSON.stringify`（含 `"`、`\`、`\n`、emoji 的字符串字段逐字节保留——Review Focus #3）；
3. 请求头含 `authorization: Bearer <token>`；
4. 非 2xx + JSON `{error:"forbidden"}` → `ApiError(403, "forbidden")`；非 JSON body → `ApiError(500, "http_500")`；
5. `requestText` 对 CSV 文本原样返回不 parse（Review Focus #4 的 client 半）；
6. `loadConfig`：缺 BASE_URL / 缺 TOKEN / TIMEOUT 非正整数 → throw；默认值 10000。

`test/result.test.ts`：
7. 对象 → 格式化 JSON 文本；字符串 → 原文；
8. >256KB 字符串 → 长度被截且尾部含 `[truncated: true]`（Review Focus #2）；
9. `toErrorResult(new ApiError(403, "forbidden"))` → `isError: true` 且文本含 `forbidden`；`AbortError/TimeoutError` → 含 `timeout`；普通 Error → 含 `network_error`（Review Focus #1 的 result 半）。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @queryjudge/mcp test`
Expected: FAIL（模块不存在；先 `pnpm install` 让 workspace 识别新包）

- [ ] **Step 3: 实现**

按 Interfaces 写 `config.ts` / `client.ts` / `result.ts`。`config.ts` 的报错文本含 Claude Code / Cursor / Codex 三个配置 JSON 示例（token 用 `<your-token>` 占位）。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @queryjudge/mcp test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/mcp pnpm-lock.yaml
git commit -m "feat(mcp): package skeleton with config, api client, result mapping"
```

---

### Task 2: 参与测评工具组（8 个）

**Files:**
- Create: `packages/mcp/src/tools/types.ts`、`packages/mcp/src/tools/participate.ts`
- Test: `packages/mcp/test/tools-participate.test.ts`

**Interfaces:**
- Consumes: Task 1 `ApiClient`。
- Produces:
  ```ts
  // src/tools/types.ts
  import type { ZodRawShape } from "zod";
  export interface ToolDef {
    name: string;
    description: string;          // 英文，面向 Agent；写清角色要求与前置条件
    schema: ZodRawShape;          // zod v3 raw shape
    handler: (client: ApiClient, args: Record<string, unknown>) => Promise<unknown>;
  }
  ```
  `participateTools: ToolDef[]`——Task 6 装配时消费。

**参数约定（四个工具任务共用）**：路径参数在 args 用 snake_case（如 `project_id`、`assignment_id`、`pair_id`），handler 拼入路径；query/body 字段与端点 schema 同名透传；响应原样返回。

| 工具 | 方法+端点 | 参数 |
|---|---|---|
| `start_exam` | POST `/api/projects/:id/exam/start` | path: `project_id` |
| `next_exam_question` | GET `/api/projects/:id/exam/next` | path: `project_id` |
| `submit_exam_answer` | POST `/api/exam/:assignmentId/submit` | path: `assignment_id`；body 同 `exam.ts` submit 内联 schema（grade/reason） |
| `next_task` | GET `/api/projects/:id/tasks/next` | path: `project_id` |
| `submit_task` | POST `/api/tasks/:assignmentId/submit` | path: `assignment_id`；body 同 `judgments.ts` submit schema |
| `my_assignments` | GET `/api/projects/:id/my/assignments` | path: `project_id`；query 同 `tasks.ts` `myAssignmentsQuerySchema` |
| `next_arbitration` | GET `/api/projects/:id/arbitration/next` | path: `project_id` |
| `submit_arbitration` | POST `/api/arbitration/:pairId/submit` | path: `pair_id`；body 同 `arbitration.ts` submit schema |

description 必含要点：`next_task`——需 rater 角色且已通过准入考试；返回 `{task: null, qualification: "required"|"suspended"}` 时分别引导 `start_exam` / 告知被熔断；`submit_task`——grade <2 必须带 reason；`start_exam`——幂等，有未答完批次返回原批次。

- [ ] **Step 1: 写失败测试**

`test/tools-participate.test.ts`：表驱动——mock `ApiClient`（`vi.fn()` 替代 `request`），对表中**每个工具**至少一个用例断言：handler 以正确 method/path（路径参数已替换）/query/body 调用；zod schema 拒绝缺 `project_id` 的调用。示例断言：
```ts
await def("next_task").handler(client, { project_id: "p1" });
expect(client.request).toHaveBeenCalledWith("GET", "/api/projects/p1/tasks/next", { query: undefined, body: undefined });
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @queryjudge/mcp exec vitest run test/tools-participate.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现** `types.ts` + `participate.ts`（8 个 ToolDef；body 字段先读对应 worker 路由文件的 zod schema 再定 raw shape，逐字段对齐）。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @queryjudge/mcp exec vitest run test/tools-participate.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/mcp/src/tools packages/mcp/test/tools-participate.test.ts
git commit -m "feat(mcp): participation tool group (exam, tasks, arbitration)"
```

---

### Task 3: 操作测评工具组 A——数据与配置（18 个）

**Files:**
- Create: `packages/mcp/src/tools/operate-data.ts`
- Test: `packages/mcp/test/tools-operate-data.test.ts`

**Interfaces:**
- Consumes: Task 2 `ToolDef`。
- Produces: `operateDataTools: ToolDef[]`。

| 工具 | 方法+端点 | 参数 |
|---|---|---|
| `list_projects` | GET `/api/projects` | — |
| `get_project` | GET `/api/projects/:id` | path: `project_id` |
| `list_queries` | GET `/api/projects/:id/queries` | path；query 同 `queries.ts` `listSchema` |
| `import_queries` | POST `/api/projects/:id/queries/import` | path；body 同 `queries.ts` `importSchema` |
| `list_query_sets` | GET `/api/projects/:id/query-sets` | path |
| `get_query_set` | GET `/api/projects/:id/query-sets/:sid` | path: `project_id`,`set_id`；query 同 `detailQuerySchema` |
| `create_query_set` | POST `/api/projects/:id/query-sets` | body 同 `createSchema`（query-sets.ts:178） |
| `preview_query_set` | POST `/api/projects/:id/query-sets/preview` | body 同 `previewSchema` |
| `update_query_set` | PATCH `/api/projects/:id/query-sets/:sid` | path；body 同 `patchSchema` |
| `delete_query_set` | DELETE `/api/projects/:id/query-sets/:sid` | path |
| `list_golden_tasks` | GET `/api/projects/:id/golden-tasks` | path |
| `create_golden_task` | POST `/api/projects/:id/golden-tasks` | body 同 `golden.ts` create schema |
| `update_golden_task` | PATCH `/api/projects/:id/golden-tasks/:tid` | path: `project_id`,`task_id`；body 同 `golden.ts` patch schema |
| `list_search_sources` | GET `/api/projects/:id/search-sources` | path |
| `test_search_source` | POST `/api/projects/:id/search-sources/:sid/test` | path: `project_id`,`source_id`；body 同 `search-sources.ts` `testSchema` |
| `list_search_source_templates` | GET `/api/search-source-templates` | — |
| `list_llm_configs` | GET `/api/projects/:id/llm-configs` | path |
| `test_llm_config` | POST `/api/projects/:id/llm-configs/:cid/test` | path: `project_id`,`config_id`；body 同 `llm-configs.ts` `testSchema` |

description 必含要点：本组全部需 project_manager/tenant_admin（list/get 类登录即可的按端点实际标注）；`create_golden_task` 支持 `from_pair_id` 从完结比对对收录；`test_*` 两种结果均 HTTP 200，看 body 的 `ok`。

- [ ] **Step 1: 写失败测试**——同 Task 2 表驱动模式；每工具至少一个请求构造用例 + schema 拒绝用例；`import_queries` 的 body 透传用例含特殊字符文本（Review Focus #3 的工具半）。
- [ ] **Step 2: 运行确认失败** — `pnpm --filter @queryjudge/mcp exec vitest run test/tools-operate-data.test.ts` → FAIL
- [ ] **Step 3: 实现** `operate-data.ts`（18 个 ToolDef；body shape 逐字段对齐 worker 路由 zod schema）。
- [ ] **Step 4: 运行确认通过** — 同上命令 → PASS
- [ ] **Step 5: Commit**

```bash
git add packages/mcp/src/tools/operate-data.ts packages/mcp/test/tools-operate-data.test.ts
git commit -m "feat(mcp): operate tool group A (projects, queries, sets, golden, sources, llm configs)"
```

---

### Task 4: 操作测评工具组 B——轮次生命周期与 LLM 操作（16 个）

**Files:**
- Create: `packages/mcp/src/tools/operate-rounds.ts`
- Test: `packages/mcp/test/tools-operate-rounds.test.ts`

**Interfaces:**
- Consumes: Task 2 `ToolDef`。
- Produces: `operateRoundsTools: ToolDef[]`。

| 工具 | 方法+端点 | 参数 |
|---|---|---|
| `list_rounds` | GET `/api/projects/:id/rounds` | path: `project_id` |
| `get_round` | GET `/api/rounds/:id` | path: `round_id` |
| `create_round` | POST `/api/projects/:id/rounds` | path；body 同 `rounds.ts` `createSchema`（含 `judgingSchema` 判定模式） |
| `start_round` | POST `/api/rounds/:id/start` | path: `round_id` |
| `get_round_progress` | GET `/api/rounds/:id/progress` | path |
| `import_results` | POST `/api/rounds/:id/import-results` | path；body 同 `rounds.ts` `importSchema` |
| `retry_round_fetch` | POST `/api/rounds/:id/fetch/retry` | path |
| `retry_llm_annotate` | POST `/api/rounds/:id/annotate/retry` | path |
| `fallback_llm_to_human` | POST `/api/rounds/:id/annotate/fallback` | path |
| `list_invalidations` | GET `/api/rounds/:id/invalidations` | path |
| `resolve_invalidations` | POST `/api/rounds/:id/invalidations/resolve` | path；body 同 `invalidations.ts` `resolveSchema` |
| `start_resample` | POST `/api/rounds/:id/resample` | path |
| `run_llm_calibration` | POST `/api/projects/:id/llm-configs/:cid/calibrations` | path: `project_id`,`config_id` |
| `list_llm_calibrations` | GET `/api/projects/:id/llm-calibrations` | path: `project_id` |
| `get_llm_calibration` | GET `/api/projects/:id/llm-calibrations/:rid` | path: `project_id`,`run_id` |
| `retry_llm_calibration` | POST `/api/projects/:id/llm-calibrations/:rid/retry` | path: `project_id`,`run_id` |

description 必含要点：本组需 project_manager/tenant_admin；`create_round`——判定模式创建后不可改，`llm_panel` 需恰好 2 个不同 enabled 配置；`start_round`——失效队列未清空返回 409 `unresolved_invalidations`，先 `resolve_invalidations`；`fallback_llm_to_human`——把 LLM 故障 pair 降级为人工，幂等；`resolve_invalidations`——`reuse` 处置必须带 reason。

- [ ] **Step 1: 写失败测试**——同表驱动模式，每工具请求构造 + schema 拒绝用例。
- [ ] **Step 2: 运行确认失败** — `pnpm --filter @queryjudge/mcp exec vitest run test/tools-operate-rounds.test.ts` → FAIL
- [ ] **Step 3: 实现** `operate-rounds.ts`。
- [ ] **Step 4: 运行确认通过** — 同上 → PASS
- [ ] **Step 5: Commit**

```bash
git add packages/mcp/src/tools/operate-rounds.ts packages/mcp/test/tools-operate-rounds.test.ts
git commit -m "feat(mcp): operate tool group B (rounds lifecycle, invalidations, llm ops)"
```

---

### Task 5: 分析数据工具组（9 个）

**Files:**
- Create: `packages/mcp/src/tools/analysis.ts`
- Test: `packages/mcp/test/tools-analysis.test.ts`

**Interfaces:**
- Consumes: Task 2 `ToolDef`；Task 1 `requestText`。
- Produces: `analysisTools: ToolDef[]`。

| 工具 | 方法+端点 | 参数 |
|---|---|---|
| `get_round_metrics` | GET `/api/rounds/:id/metrics` | path: `round_id`；query: `k?`/`gain?`/`weight?`/`relevance_threshold?` |
| `compare_rounds` | GET `/api/rounds/:a/compare/:b` | path: `round_a`,`round_b`；query: `k?` |
| `get_query_judgments` | GET `/api/rounds/:id/queries/:queryId/judgments` | path: `round_id`,`query_id` |
| `get_round_qc` | GET `/api/rounds/:id/qc` | path: `round_id` |
| `get_performance` | GET `/api/projects/:id/performance` | path；query: `from?`/`to?`/`round_id?` |
| `get_performance_csv` | GET `/api/projects/:id/performance.csv` | 同上；**requestText** |
| `search_judgments` | GET `/api/projects/:id/judgments` | path；query 同 `performance.ts` judgments 端点 query schema |
| `export_labels_csv` | GET `/api/projects/:id/labels.csv` | path；**requestText** |
| `list_audit_logs` | GET `/api/projects/:id/audit-logs` | path；query 同 `audit.ts` 列表 query schema（action/entity/时间/分页） |

description 必含要点：metrics/compare/qc/performance/search_judgments/audit 需 PM/admin（越权 403 原样透传）；`get_round_metrics` 的默认口径（k=5,10,20、gain=exp、weight=frequency）；`compare_rounds` 固定口径不可调；两个 CSV 工具返回原文。

- [ ] **Step 1: 写失败测试**——表驱动同上；CSV 两用例断言走 `requestText` 且返回值不 JSON.parse（Review Focus #4 的工具半）。
- [ ] **Step 2: 运行确认失败** — `pnpm --filter @queryjudge/mcp exec vitest run test/tools-analysis.test.ts` → FAIL
- [ ] **Step 3: 实现** `analysis.ts`。
- [ ] **Step 4: 运行确认通过** — 同上 → PASS
- [ ] **Step 5: Commit**

```bash
git add packages/mcp/src/tools/analysis.ts packages/mcp/test/tools-analysis.test.ts
git commit -m "feat(mcp): analysis tool group (metrics, compare, drilldown, performance, audit)"
```

---

### Task 6: server 装配 + instructions + bin 入口

**Files:**
- Create: `packages/mcp/src/server.ts`、`packages/mcp/src/index.ts`
- Test: `packages/mcp/test/server.test.ts`

**Interfaces:**
- Consumes: Task 1 `loadConfig`/`ApiClient`/`toToolResult`/`toErrorResult`；Task 2–5 四个工具数组。
- Produces:
  ```ts
  // src/server.ts
  export const ALL_TOOLS: ToolDef[]; // 8+18+16+9 = 51，顺序：participate → operateData → operateRounds → analysis
  export function buildServer(client: ApiClient): McpServer;
  // new McpServer({name:"queryjudge", version}, {instructions: INSTRUCTIONS})
  // 逐 ToolDef registerTool(name, {description, inputSchema: schema}, async (args) =>
  //   { try { return toToolResult(await def.handler(client, args)) } catch (e) { return toErrorResult(e) } })
  ```
  `INSTRUCTIONS`（server 级，英文）要点：三组工具关系；参与路径前置（先 `start_exam` 通过后才可 `next_task`；grade<2 必填 reason）；角色决定可用工具（403 = 角色不足，换账号或找管理员）；分析从 `list_projects` → `list_rounds` → `get_round_metrics` 开始。
  `src/index.ts`（bin，`#!/usr/bin/env node` 首行）：`loadConfig(process.env)`（throw → 打印消息到 stderr、`process.exit(1)`）→ `buildServer(new ApiClient(cfg))` → `await server.connect(new StdioServerTransport())`。

- [ ] **Step 1: 写失败测试**

`test/server.test.ts`（SDK `InMemoryTransport.createLinkedPair()` + `Client`，SDK 1.x 路径 `@modelcontextprotocol/sdk/inMemory.js` / `client/index.js`）：
1. `tools/list` 返回 51 个工具，名字与四个工具表完全一致（快照或集合断言），每个都有非空 description；
2. 抽查 `next_task` 经 client 调通（mock fetch 返回 `{task:null}`），content[0].text 为 JSON；
3. handler 抛 `ApiError(403,"forbidden")` 时工具结果为 `isError:true` 且文本含 `forbidden`（不抛出、连接不断）；
4. `loadConfig({})` 抛错文本含 `QUERYJUDGE_BASE_URL` 与配置示例（Review Focus #5）。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @queryjudge/mcp exec vitest run test/server.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现** `server.ts` + `index.ts`；`pnpm --filter @queryjudge/mcp build` 确认 tsc 通过、`dist/index.js` 首行 shebang 保留。

- [ ] **Step 4: 运行确认通过 + 全量回归**

Run: `pnpm --filter @queryjudge/mcp test && pnpm --filter @queryjudge/mcp build`
Expected: 全 PASS + 构建成功

- [ ] **Step 5: Commit**

```bash
git add packages/mcp/src/server.ts packages/mcp/src/index.ts packages/mcp/test/server.test.ts
git commit -m "feat(mcp): server assembly, instructions, stdio bin entry"
```

---

### Task 7: e2e 冒烟脚本（真实 worker + stdio MCP）

**Files:**
- Create: `scripts/e2e-mcp.mjs`（根 scripts/，node >=20，无新依赖——SDK 从 `packages/mcp/node_modules` 解析或根 devDep，实施时择一并在脚本头注释）
- Modify: 根 `package.json`（加 `"e2e:mcp": "node scripts/e2e-mcp.mjs"`）

**Interfaces:**
- Consumes: 前六个任务全部；worker 既有 REST（契约见 `packages/worker/src/routes/*`）；SDK client（`@modelcontextprotocol/sdk/client/index.js` + `client/stdio.js`）。
- Produces: `pnpm e2e:mcp` 一键冒烟（CI 不挂，手动/发布前跑）。

流程（脚本内顺序执行，每步失败即非零退出并打印上下文）：
1. `pnpm --filter worker exec wrangler d1 migrations apply DB --local` → spawn `pnpm --filter worker exec wrangler dev --port 8799`；轮询 `GET /api/health` 至 200（60s 超时）；
2. REST 夹具（fetch 直连 worker，cookie 会话）：注册 admin（首个用户）→ 建项目 → `POST queries/import` 导入 3 条查询（CSV 文本）→ `POST /api/projects/:id/rounds` 建 draft 轮次 → `POST import-results` 导入每查询 2 商品的 CSV → 建 3 条黄金题（`create_golden_task`，grade 用已知值）→ `POST start` 启动轮次 → 邀请 rater 成员（`POST /api/members`，取初始密码）→ rater 登录 → `POST /api/tokens` 得 rater token；admin 同样自建 token；
3. `pnpm --filter @queryjudge/mcp build`；SDK stdio client spawn `node packages/mcp/dist/index.js`（env 传 `QUERYJUDGE_BASE_URL=http://localhost:8799` + rater token）；
4. **参与链路**：`start_exam` → 循环 `next_exam_question`/`submit_exam_answer`（答案用第 2 步写入的已知 grade）至资格通过 → `next_task` 取题 → `submit_task`（grade 3）→ `my_assignments` 断言含已提交记录；
5. **分析链路**（admin token 另起 client）：`list_projects` → `list_rounds` → `get_round_metrics` 断言返回含 `overall` 块；
6. 清理：kill worker 与 MCP 子进程（`finally` 兜底）。

- [ ] **Step 1: 实现脚本**（按上六步；REST 夹具的字段名以 worker 路由 zod schema 为准）。
- [ ] **Step 2: 运行冒烟**

Run: `pnpm e2e:mcp`
Expected: 退出码 0，输出两条链路的关键断言通过日志

- [ ] **Step 3: 排障并修到通过**（常见：端口占用→换端口；迁移未应用→步骤 1 重跑；考试批次>黄金题数→以实际返回批次数为准循环）。

- [ ] **Step 4: Commit**

```bash
git add scripts/e2e-mcp.mjs package.json
git commit -m "test(mcp): e2e smoke over real worker dev + stdio client"
```

---

### Task 8: 文档与发布清单

**Files:**
- Modify: `README.md`（「接入指南」加 `### 开放 MCP` 小节，替换 M9a 的"后续版本"预告）
- Create: `packages/mcp/README.md`
- Modify: `CHANGELOG.md`（新增 1.4.0 段：M9a + M9b）

- [ ] **Step 1: README `### 开放 MCP`**：三步接入（界面建 token → 各 Agent 配置 → 对话驱动测评）；Claude Code（`claude mcp add` 或 settings JSON）、Cursor（`mcp.json`）、Codex（`config.toml`）各一段配置示例（env 两变量 + 可选 `QUERYJUDGE_TIMEOUT_MS`）；三组工具速览表（组名/代表工具/角色要求）；安全注意（token 保密、按角色建专用账号、泄露即吊销）；链到 `packages/mcp/README.md`。
- [ ] **Step 2: `packages/mcp/README.md`**：安装（`npx @queryjudge/mcp`）、env 表、51 工具清单（按组分表，含一句话描述）、故障排查表（401=token 失效或吊销；403=角色不足；`session_required`=管理端点不适用；`qualification: required`=先考试；`invalid_params`=参数对照工具 schema）。
- [ ] **Step 3: CHANGELOG 1.4.0**：`Added`——API token 认证与管理端点/管理页；`@queryjudge/mcp` 包（51 工具三组）；e2e 冒烟脚本。
- [ ] **Step 4: 校验 + 发布清单核对**（发布为手动步骤，不本会话执行）：`npm view @queryjudge/mcp` 查名可用 → `pnpm --filter @queryjudge/mcp build && npm publish --access public`（需 npm 登录与 scope 权限）；README 链接渲染无误。

```bash
git add README.md packages/mcp/README.md CHANGELOG.md
git commit -m "docs: open mcp chapter, package readme, changelog 1.4.0"
```

---

## Self-Review 记录

- Spec 覆盖：§5.2 四组工具 51 个 → T2–T5（逐表核对数量 8/18/16/9）；client/截断/错误映射 → T1；server/instructions/bin → T6；§7 e2e → T7；§5.4 文档 → T8；§6 安全（env-only token、isError 透传）→ T1/T6 测试。
- 类型一致：`ToolDef`（T2 定义，T3–T6 消费）、`ApiClient.request/requestText`（T1 定义，T2–T5 消费）、`ALL_TOOLS/buildServer`（T6 定义，T7 间接消费）签名一致。
- 依赖序：T1 → T2 → T3/T4/T5（互不依赖，可并行）→ T6 → T7 → T8。
- 比例：8 个任务；工具任务以表格钉决策，未抄写实现代码。
