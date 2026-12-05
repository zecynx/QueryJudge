# P1 端口抽离 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `packages/worker` 内引入平台中立的运行时服务端口（Database/SessionStore/PasswordHasher/JobQueue/WorkersAiRunner/Config）与 `createApp(buildServices)` 工厂，还清 `db.batch` 与原生 SQL 两笔技术债，并把 schema 默认值里的 `unixepoch()` 改为应用层生成（`judging/reuse.ts`、`routes/invalidations.ts`、`db/dialect.ts` 的存量嵌入 SQL 延后到 Postgres 方言项目，见 spec §7），行为零变化，现有 miniflare 测试全程保持绿。

**Architecture:** 适配器在请求入口用 `buildServices(env)` 把 Cloudflare 绑定装配成 `Services`；Hono 中间件把 `Services` 放进 `c.var`，路由与领域代码只经 `services(c)` / `dbFor(c)` 访问能力。端口接口定义在 `src/runtime/services.ts`，唯一的 Cloudflare 实现集中在 `src/adapters/cloudflare/`。P1 结束时除 `src/adapters/cloudflare/**`、`src/env.ts`、`src/index.ts` 外，代码不得出现 `@cloudflare/*`、`c.env.`；`db.batch` 只允许在 `src/db/unit-of-work.ts`，原生 SQL 只允许在 `src/db/dialect.ts`；`unixepoch()` 的 schema 文件规则即时生效，`judging/reuse.ts`、`routes/invalidations.ts`、`db/dialect.ts` 的存量嵌入 SQL 延后到 Postgres 方言项目（spec §7）。

**Tech Stack:** Hono 4、drizzle-orm 0.45（D1 driver，P1 不变）、argon2-wasm-edge、vitest 4 + @cloudflare/vitest-pool-workers（P1 测试基建不变）、TypeScript 5.9。

**Spec:** [docs/superpowers/specs/2026-12-05-cloudflare-decoupling-design.md](../specs/2026-12-05-cloudflare-decoupling-design.md) §5、§6、§8（P1）

## Global Constraints

- **行为冻结**：P1 不得改变任何 HTTP 契约、响应形状、错误码、队列消息体、重试语义、cron 行为。
- **不新增迁移**：`packages/worker/drizzle/` 一个文件都不改；DDL 不动。
- **事务唯一入口**：P1 结束后 `db.batch(` 只允许出现在 `src/db/unit-of-work.ts`；其余调用一律 `unitOfWork(db, (tx) => [...])`，且语句必须用回调提供的 `tx` 构建。
- **原生 SQL 唯一入口**：`db.run(sql\`…\`)` 只允许出现在 `src/db/dialect.ts`；schema 里的 `sql` 片段（如 `sql\`1\``）不在本条范围。
- **无 SQLite 专属函数**：`src/db/schema*.ts` 不得再出现 `unixepoch()`；时间戳由 `$defaultFn` 生成。
- **边界**：`src/runtime/**`、`src/routes/**`、`src/middleware/**`、`src/judging/**`、`src/llm/**`、`src/auth/**`、`src/db/{schema*,client,unit-of-work,dialect}.ts` 不得 import `@cloudflare/*`，不得引用 `c.env.`。
- **过渡例外**：Task 1–9 期间 `auth/crypto.ts` 可临时 re-export 适配器的哈希实现、`AppEnv.Bindings` 可暂时保留 `Env` 类型以保持编译；Task 10 必须清除全部过渡物。
- 每个 Task 以 `pnpm --filter worker test` 全绿收尾；最终提交前跑 `pnpm -r test`。
- 提交信息用 conventional commits：`refactor(worker): …` / `test(worker): …`。

## Review Focus

1. **`unitOfWork` 原子性**：批次中任一条失败必须全部回滚，不得出现半提交（bootstrap 注册、判定写入依赖此语义）。测试在 Task 5。
2. **可选绑定缺失**：`SEARCH_FETCH` / `LLM_ANNOTATE` / `AI` 缺失时，必须维持现有降级（路由 503 `queue_not_configured`、`enqueueLlmJobs` 返回 0、Workers AI 报 `not_configured`），绝不崩溃。测试在 Task 7。
3. **省略 `created_at` 的插入**：TS 侧改为 `$defaultFn` 后，所有不显式传时间戳的插入（含 route 与 seed）仍必须得到当前时间；原生 SQL 插入依赖的 DB 默认值保持不变。测试在 Task 10。
4. **密码哈希跨实现兼容**：argon2id 参数固定为 `m=65536,t=3,p=1,hashLength=32,salt=16`，编码串前缀与验证行为不得变化。测试在 Task 1。
5. **会话续期**：一小时内重复读取不得重复写入；续期写失败不得使有效会话失效。测试在 Task 4。

---

### Task 1: Service 端口 + Cloudflare 装配器

**Files:**
- Create: `packages/worker/src/runtime/services.ts`
- Create: `packages/worker/src/adapters/cloudflare/passwords.ts`
- Create: `packages/worker/src/adapters/cloudflare/services.ts`
- Modify: `packages/worker/src/auth/crypto.ts`（哈希实现移出，暂时 re-export 以保持编译）
- Test: `packages/worker/test/services.test.ts`

**Interfaces:**
- Produces（后续所有 Task 依赖，签名照抄）：

```ts
// src/runtime/services.ts
export interface CoreConfig {
  masterKey: string;
  credentialKey?: string;
  demoMode: boolean;
  demoResetToken?: string;
}

/** KV 形接口；KVNamespace 结构性满足它，测试可直接传 env.SESSIONS。 */
export interface SessionStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface JobQueue<T> {
  send(body: T, options?: { delaySeconds?: number }): Promise<void>;
  sendBatch(messages: { body: T }[]): Promise<void>;
}

export interface WorkersAiRunner {
  run(model: string, input: {
    messages: Array<{ role: string; content: string }>;
  }): Promise<unknown>;
}

export interface Services {
  db: DrizzleDb; // P1 仍为 DrizzleD1Database 别名；P2/P3 方言中立化
  sessions: SessionStore;
  passwords: PasswordHasher;
  config: CoreConfig;
  queues: {
    searchFetch?: JobQueue<FetchMessageBody>;
    llmAnnotate?: JobQueue<LlmMessageBody>;
  };
  workersAi?: WorkersAiRunner;
}
```

- `src/adapters/cloudflare/services.ts` 导出 `buildServices(env: Env): Services`：`db: createDb(env)`、`sessions: env.SESSIONS`、`passwords: argon2PasswordHasher`、`config: { masterKey: env.MASTER_KEY, credentialKey: env.CREDENTIAL_KEY, demoMode: env.DEMO_MODE === "true", demoResetToken: env.DEMO_RESET_TOKEN }`、`queues: { searchFetch: env.SEARCH_FETCH, llmAnnotate: env.LLM_ANNOTATE }`、`workersAi: env.AI ? { run: (model, input) => env.AI!.run(model as never, input as never) } : undefined`。
- 若 `Queue<T>`/`KVNamespace` 与端口的结构赋值不被 TS 接受，在 `buildServices` 内加最小包装（封装 `send`/`sendBatch`/`put` 三个方法），不要放宽端口类型。

- [ ] **Step 1: 写失败测试**

`packages/worker/test/services.test.ts`：

```ts
/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { buildServices } from "../src/adapters/cloudflare/services";
import type { Env } from "../src/env";

describe("buildServices", () => {
  it("exposes the platform bindings through ports", () => {
    const services = buildServices(env as unknown as Env);
    expect(services.db).toBeDefined();
    expect(services.sessions).toBe(env.SESSIONS);
    expect(services.queues.searchFetch).toBe(env.SEARCH_FETCH);
    expect(services.queues.llmAnnotate).toBe(env.LLM_ANNOTATE);
  });

  it("maps config flags", () => {
    const services = buildServices({ ...env, DEMO_MODE: "true" } as unknown as Env);
    expect(services.config.demoMode).toBe(true);
    expect(services.config.masterKey).toBe(env.MASTER_KEY);
  });

  it("produces compatible argon2id hashes", async () => {
    const { passwords } = buildServices(env as unknown as Env);
    const hash = await passwords.hash("correct horse battery staple");
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(hash).toContain("m=65536,t=3,p=1");
    expect(await passwords.verify(hash, "correct horse battery staple")).toBe(true);
    expect(await passwords.verify(hash, "wrong")).toBe(false);
  });
});
```

测试文件取绑定的方式以 `packages/worker/test/` 现有写法为准（`import { env } from "cloudflare:test"`，文件首行带 `/// <reference types="@cloudflare/vitest-pool-workers/types" />`）。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter worker test -- services.test.ts`
Expected: FAIL — `../src/adapters/cloudflare/services` 不存在。

- [ ] **Step 3: 实现端口与适配器**

- `src/runtime/services.ts`：照上面的接口定义落文件；`FetchMessageBody`、`LlmMessageBody` 用 `import type` 从 `judging/fetch-consumer`、`llm/annotate-consumer` 引入。
- `src/adapters/cloudflare/passwords.ts`：把 `auth/crypto.ts` 中 argon2 常量、`ensureWASM`、`hashPassword`、`verifyPassword` 原样搬入，导出 `argon2PasswordHasher: PasswordHasher = { hash: hashPassword, verify: verifyPassword }`。
- `src/auth/crypto.ts`：只保留 `generateToken()`；临时加 `export { hashPassword, verifyPassword } from "../adapters/cloudflare/passwords";`（Task 4 删除）。
- `src/adapters/cloudflare/services.ts`：实现 `buildServices`。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter worker test`
Expected: PASS（全量）。新测试 + 原有 auth/demo 测试都过。

- [ ] **Step 5: 提交**

```bash
git add packages/worker/src/runtime/services.ts packages/worker/src/adapters/cloudflare packages/worker/src/auth/crypto.ts packages/worker/test/services.test.ts
git commit -m "refactor(worker): add runtime service ports and cloudflare adapters"
```

---

### Task 2: `createApp` 工厂 + Services 上下文

**Files:**
- Create: `packages/worker/src/runtime/context.ts`
- Create: `packages/worker/src/runtime/app.ts`
- Modify: `packages/worker/src/middleware/auth.ts`（`AuthVariables`/`AppEnv` 迁出并 re-export）
- Modify: `packages/worker/src/index.ts`（改用 `createApp` + `buildServices`）
- Test: 现有套件（`test/auth.test.ts`、`test/db.test.ts` 覆盖 health/setup）

**Interfaces:**
- Produces：

```ts
// src/runtime/context.ts
export interface AuthVariables {
  session: SessionData;
  authMethod: "session" | "token";
}
export interface AppEnv {
  Bindings: Env; // 过渡：Task 10 改为 Record<string, unknown>
  Variables: AuthVariables & { services: Services };
}
export function services(c: Context<AppEnv>): Services;
export function dbFor(c: Context<AppEnv>): DrizzleDb;

// src/runtime/app.ts
export function createApp(
  buildServices: (bindings: Record<string, unknown>) => Services | Promise<Services>,
): Hono<AppEnv>;
```

- `middleware/auth.ts` 删除本地 `AuthVariables`/`AppEnv` 定义，改为 `import type { AppEnv, AuthVariables } from "../runtime/context"` 并 `export type { AppEnv } from "../runtime/context"`（保持 24 个路由文件的既有 import 路径不变）。
- `createApp` 内注册顺序：`app.use("*", services 中间件)` → `app.onError(...)` → `/api/health` → `/api/setup/status` → 现有全部 `app.route(...)`（整体从 `index.ts` 搬入，路径与顺序一字不差）。
- `index.ts` 变为：`const app = createApp((bindings) => buildServices(bindings as unknown as Env));`，`export { app }`，default export 的 `fetch: app.fetch` 不变；`queue` / `scheduled` 本 Task 不动。

- [ ] **Step 1: 写会失败的工厂测试**

在 `test/services.test.ts` 追加（此时 `createApp` 尚不存在，导入即失败）：

```ts
import { createApp } from "../src/runtime/app";

it("createApp wires injected services into handlers", async () => {
  const app = createApp(() => buildServices(env as unknown as Env));
  const res = await app.request("https://example.com/api/health");
  expect(res.status).toBe(200);
  await expect(res.json()).resolves.toEqual({ ok: true });
});
```

Run: `pnpm --filter worker test -- services.test.ts`
Expected: FAIL — `../src/runtime/app` 不存在。

- [ ] **Step 2: 落地 runtime/context.ts 与 runtime/app.ts**

`/api/setup/status` 改为 `dbFor(c).select(...)`；其余路由代码本 Task 不动（`c.env` 仍可用）。

- [ ] **Step 3: 改造 middleware/auth.ts 与 index.ts**

`index.ts` 中 `app.get(...)`、`app.route(...)` 全部删除，改由 `createApp` 装配。确保 `export { app }` 仍在（脚本或测试可能引用）。

- [ ] **Step 4: 全量测试**

Run: `pnpm --filter worker test`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/worker/src/runtime packages/worker/src/middleware/auth.ts packages/worker/src/index.ts packages/worker/test/services.test.ts
git commit -m "refactor(worker): assemble the hono app through createApp and request services"
```

---

### Task 3: 路由与中间件的 DB 访问改走 Services

**Files:**
- Modify: `packages/worker/src/routes/*.ts`（24 个路由文件，以 `grep createDb(c.env)` 结果为准）
- Modify: `packages/worker/src/middleware/auth.ts`
- Test: 现有全量套件 + grep 断言

**Interfaces:**
- Consumes: `dbFor(c)`（Task 2）。
- Produces: 路由层不再出现 `createDb(c.env)`；消费者/`index.ts` 的 `createDb(env)` 留给 Task 7。

- [ ] **Step 1: 机械替换**

每个路由文件把 `createDb(c.env)` 替换为 `dbFor(c)`，并从 `../runtime/context` import `dbFor`；删除不再使用的 `createDb` import（`DrizzleDb` 类型 import 若仍用于参数标注则保留）。`middleware/auth.ts` 的 3 处同样处理。

- [ ] **Step 2: 验证没有漏网**

Run: `grep -rn "createDb(c.env)" packages/worker/src/routes packages/worker/src/middleware`
Expected: 无输出。

Run: `pnpm --filter worker test`
Expected: PASS。

- [ ] **Step 3: 提交**

```bash
git add packages/worker/src/routes packages/worker/src/middleware/auth.ts
git commit -m "refactor(worker): route handlers read the database from request services"
```

---

### Task 4: 认证端口（SessionStore + PasswordHasher）

**Files:**
- Modify: `packages/worker/src/auth/session.ts`（`KVNamespace` → `SessionStore`）
- Modify: `packages/worker/src/middleware/auth.ts`
- Modify: `packages/worker/src/routes/auth.ts`
- Modify: `packages/worker/src/routes/members.ts`
- Modify: `packages/worker/src/demo/seed-base.ts`、`packages/worker/src/demo/seed.ts`
- Modify: `packages/worker/src/routes/demo.ts`、`packages/worker/src/index.ts`（seed 调用传 hasher）
- Modify: `packages/worker/test/demo-seed-base.test.ts`、`test/demo-seed-rounds.test.ts`、`test/demo-reset.test.ts`（seed 调用传 `argon2PasswordHasher`）
- Test: `packages/worker/test/session-store.test.ts`

**Interfaces:**
- `auth/session.ts`：四个函数的第一个参数类型 `KVNamespace` → `SessionStore`；`put` 调用改为 `store.put(key, value, { expirationTtl })`。
- `seedDemoData(db: DrizzleDb, passwords: PasswordHasher)`；`seedDemoBase(db, passwords)`；`seedDemoRounds` 不变。
- 删除 `auth/crypto.ts` 的临时 re-export；`generateToken` 保留。
- 说明：spec §6.4 建议把"每小时最多续期一次"的节流移入 CF 适配器；本计划保留在 session 服务中——策略本身可移植，且对所有后端都能避免写放大，适配器只负责 TTL 映射，语义与 spec 一致。

- [ ] **Step 1: 写行为护栏测试（当前实现也应为绿）**

本 Task 的会话存储改造是行为保持型：下面的测试锁住"续期节流"和"续期失败不踢人"两条既有语义，改造后必须继续通过。

`packages/worker/test/session-store.test.ts`：

```ts
import { describe, expect, it } from "vitest";
import { readSessionWithRenewal } from "../src/auth/session";
import type { SessionStore } from "../src/runtime/services";

function stored(lastRenewedAt: number): string {
  return JSON.stringify({ userId: "u1", tenantId: "t1", lastRenewedAt });
}

describe("session store port", () => {
  it("does not rewrite a session inside the hourly renewal window", async () => {
    const writes: string[] = [];
    const store: SessionStore = {
      get: async () => stored(Date.now()),
      put: async () => { writes.push("put"); },
      delete: async () => {},
    };
    const result = await readSessionWithRenewal(store, "tok");
    expect(result?.renewed).toBe(false);
    expect(writes).toHaveLength(0);
  });

  it("keeps the session valid when the renewal write fails", async () => {
    const store: SessionStore = {
      get: async () => stored(0),
      put: async () => { throw new Error("storage write limit"); },
      delete: async () => {},
    };
    const result = await readSessionWithRenewal(store, "tok");
    expect(result?.session).toEqual({ userId: "u1", tenantId: "t1" });
  });
});
```

- [ ] **Step 2: 基线确认**

Run: `pnpm --filter worker test -- session-store.test.ts`
Expected: PASS（护栏就位；改造后必须仍 PASS）。

- [ ] **Step 3: 实现迁移**

- `auth/session.ts` 换类型与调用；注释里 KV 专属说明改为"避免写放大，最多每小时续期一次"。
- `middleware/auth.ts`：`readSessionWithRenewal(services(c).sessions, token)`，其余 `createDb(c.env)` 已是 `dbFor(c)`。
- `routes/auth.ts`：`services(c).sessions` 三处；`hashPassword`/`verifyPassword` → `services(c).passwords.hash/verify`。
- `routes/members.ts`：两处 `hashPassword` → `services(c).passwords.hash`；`generateToken` 继续从 `auth/crypto` 引入。
- `demo/seed-base.ts`：`hashPassword` → 参数 `passwords.hash`；`seed.ts` 透传；`routes/demo.ts` 与 `index.ts` 的调用方从 `buildServices(...)` 取 `db`/`passwords`（此 Task 可临时在调用处 `buildServices(env as Env)`，Task 7 再收口到统一入口）。
- 删除 `auth/crypto.ts` 的 re-export 与 argon2 import。

- [ ] **Step 4: 全量测试**

Run: `pnpm --filter worker test`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/worker/src/auth packages/worker/src/routes/auth.ts packages/worker/src/routes/members.ts packages/worker/src/demo packages/worker/src/routes/demo.ts packages/worker/src/index.ts packages/worker/src/middleware/auth.ts packages/worker/test
git commit -m "refactor(worker): move sessions and passwords behind runtime ports"
```

---

### Task 5: `unitOfWork` + 替换全部 `db.batch`

**Files:**
- Create: `packages/worker/src/db/unit-of-work.ts`
- Modify: `packages/worker/src/routes/auth.ts`（:47）
- Modify: `packages/worker/src/routes/members.ts`（:140）
- Modify: `packages/worker/src/routes/projects.ts`（:152）
- Modify: `packages/worker/src/routes/judgments.ts`（:387、:401）
- Modify: `packages/worker/src/routes/arbitration.ts`（:283）
- Modify: `packages/worker/src/routes/rounds.ts`（:1091）
- Modify: `packages/worker/src/routes/invalidations.ts`（全部 `.batch(`）
- Modify: `packages/worker/src/routes/query-sets.ts`（:445）
- Modify: `packages/worker/src/judging/finalize.ts`（:153、:161）
- Modify: `packages/worker/src/judging/reuse.ts`（:156、:180）
- Modify: `packages/worker/src/demo/seed-base.ts`（:55、:91）
- Test: `packages/worker/test/unit-of-work.test.ts`

**Interfaces:**
- Produces：

```ts
export interface UnitOfWorkResult { changes: number }

/** 只接受写语句；语句必须用回调提供的 tx 构建，不得引用外层 db。 */
export async function unitOfWork(
  db: DrizzleDb,
  build: (tx: DrizzleDb) => readonly BatchItem<"sqlite">[],
): Promise<UnitOfWorkResult[]>;
```

- 实现：`build` 为空数组时返回 `[]`；否则 `db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]])`，结果映射为 `{ changes: r.meta.changes }`。
- D1 语义保持：整批原子、全成或全败。

- [ ] **Step 1: 写失败测试**

`packages/worker/test/unit-of-work.test.ts`：

```ts
/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { unitOfWork } from "../src/db/unit-of-work";
import { tenants } from "../src/db/schema";
import type { Env } from "../src/env";

describe("unitOfWork", () => {
  it("returns one change count per statement", async () => {
    const db = createDb(env as unknown as Env);
    const id = crypto.randomUUID();
    const results = await unitOfWork(db, (tx) => [
      tx.insert(tenants).values({ id, name: "a" }),
      tx.insert(tenants).values({ id: crypto.randomUUID(), name: "b" }),
    ]);
    expect(results).toEqual([{ changes: 1 }, { changes: 1 }]);
  });

  it("rolls back every statement when one fails", async () => {
    const db = createDb(env as unknown as Env);
    const id = crypto.randomUUID();
    await expect(
      unitOfWork(db, (tx) => [
        tx.insert(tenants).values({ id, name: "first" }),
        tx.insert(tenants).values({ id, name: "duplicate" }),
      ]),
    ).rejects.toThrow();
    const rows = await db.select().from(tenants).where(eq(tenants.id, id));
    expect(rows).toHaveLength(0);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter worker test -- unit-of-work.test.ts`
Expected: FAIL — 模块不存在。

- [ ] **Step 3: 实现并逐点替换**

对每个调用点：`db.batch([a, b])` → `unitOfWork(db, (tx) => [a, b])`，其中 `a`/`b` 改用 `tx` 构建；结果 `r.meta.changes` → `r.changes`。注意：

- `judging/reuse.ts`：`chunk.flatMap((r) => [tx.insert(...), tx.update(...)])`，结果索引读取 `results[j * 2 + 1].changes`。
- `routes/query-sets.ts` 与 `demo/seed-base.ts` 的分块循环：在回调内对该 chunk 构建语句，不要把外层 `db` 构建的数组传进去。
- `routes/rounds.ts`：`const [updated] = await unitOfWork(...)`，随后 `updated.changes`。
- `routes/invalidations.ts`：以 `grep -n "\.batch("` 找全，逐个替换。

- [ ] **Step 4: 验证并全量测试**

Run: `grep -rn "db.batch(" packages/worker/src --include="*.ts"`
Expected: 只命中 `src/db/unit-of-work.ts`。

Run: `pnpm --filter worker test`
Expected: PASS（重点：bootstrap、judgments、reuse、invalidations、demo 相关套件）。

- [ ] **Step 5: 提交**

```bash
git add packages/worker/src/db/unit-of-work.ts packages/worker/src/routes packages/worker/src/judging packages/worker/src/demo packages/worker/test/unit-of-work.test.ts
git commit -m "refactor(worker): replace d1 batch calls with a unitOfWork port"
```

---

### Task 6: Demo/Config 与凭证密钥改走 Services

**Files:**
- Modify: `packages/worker/src/demo/gate.ts`
- Modify: `packages/worker/src/middleware/demo-guard.ts`
- Modify: `packages/worker/src/routes/demo.ts`
- Modify: `packages/worker/src/routes/rounds.ts`
- Modify: `packages/worker/src/routes/search-sources.ts`
- Modify: `packages/worker/src/routes/llm-configs.ts`
- Modify: `packages/worker/src/index.ts`（scheduled 的 `isDemoMode`）
- Test: 现有 `demo-*`、`search-sources`、`auth` 套件

**Interfaces:**
- `isDemoMode(config: CoreConfig): boolean`（原 `isDemoMode(env: Env)`）。
- 路由内的 `credentialKey(env)` 改为 `credentialKey(config: CoreConfig)`，内部调用 `loadCredentialKey({ CREDENTIAL_KEY: config.credentialKey })`。
- `c.env.DEMO_RESET_TOKEN` → `services(c).config.demoResetToken`。

- [ ] **Step 1: 改 `demo/gate.ts` 与调用方**

`isDemoMode` 签名改为接收 `CoreConfig`；`middleware/demo-guard.ts`、`routes/demo.ts`、`routes/rounds.ts` 用 `services(c).config`；`index.ts` scheduled 暂时用 `buildServices(env).config`（Task 7 收口）。

- [ ] **Step 2: 改凭证密钥访问**

`routes/search-sources.ts` 的 `credentialKey(env: Env)` 与 `routes/llm-configs.ts:134` 改为接收 `CoreConfig`；调用点传 `services(c).config`。保持"无密钥时 503 `encryption_not_configured`"的既有行为。

- [ ] **Step 3: 验证残留并全量测试**

Run: `grep -rn "c.env\." packages/worker/src/routes packages/worker/src/middleware`
Expected: 只剩 Task 7 负责的队列/AI 访问（`routes/rounds.ts`、`llm-configs.ts`、`llm-calibrations.ts`），不得出现 `DEMO_MODE`/`DEMO_RESET_TOKEN`/`CREDENTIAL_KEY`/`SESSIONS`。

Run: `pnpm --filter worker test`
Expected: PASS。

- [ ] **Step 4: 提交**

```bash
git add packages/worker/src/demo/gate.ts packages/worker/src/middleware/demo-guard.ts packages/worker/src/routes packages/worker/src/index.ts
git commit -m "refactor(worker): read demo and credential config from services"
```

---

### Task 7: 队列与 Workers AI 端口化

**Files:**
- Modify: `packages/worker/src/judging/fetch-consumer.ts`
- Modify: `packages/worker/src/llm/annotate-consumer.ts`
- Modify: `packages/worker/src/llm/enqueue.ts`
- Modify: `packages/worker/src/llm/routing.ts`
- Modify: `packages/worker/src/llm/provider.ts`
- Create: `packages/worker/src/adapters/cloudflare/entry.ts`
- Modify: `packages/worker/src/routes/rounds.ts`、`invalidations.ts`、`llm-configs.ts`、`llm-calibrations.ts`
- Modify: `packages/worker/src/index.ts`
- Modify: `packages/worker/test/fetch-consumer.test.ts`、`llm-annotate.test.ts`、`llm-enqueue.test.ts`、`llm-routing.test.ts`、`llm-calibrations.test.ts`、`llm-configs.test.ts`、`llm-provider.test.ts`
- Test: 更新后的既有测试（`llm-enqueue.test.ts` 的缺失绑定用例即行为契约）

**Interfaces:**
- `handleFetchBatch(services: Services, batch: FetchBatch): Promise<void>`
- `handleLlmBatch(services: Services, batch: LlmBatch): Promise<void>`
- `finalizeRoundIfComplete(db: DrizzleDb, llmQueue: JobQueue<LlmMessageBody> | undefined, roundId: string): Promise<void>`
- `enqueueLlmJobs(db: DrizzleDb, queue: JobQueue<LlmMessageBody> | undefined, roundId: string, pairIds?: string[]): Promise<number>`
- `routeCascadePrimaryVote(db: DrizzleDb, queue: JobQueue<LlmMessageBody> | undefined, job: {...原签名}): Promise<void>`
- `annotateWithWorkersAI(ai: WorkersAiRunner | undefined, model: string, prompt: string, maxGrade: number)`（`Ai` 类型离开 provider）
- `src/adapters/cloudflare/entry.ts`：
  - `handleQueue(batch: MessageBatch<FetchMessageBody> | MessageBatch<LlmMessageBody>, env: Env): Promise<void>`（按 `batch.queue` 分派，未知队列 ack 并 log，保持现语义）
  - `handleScheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void>`（cron 字符串与 DEMO_MODE 判断保持现状，`seedDemoData(services.db, services.passwords)`、`runHourlyRecovery(services.db, new Date())`）
- 队列缺失语义冻结：`enqueueLlmJobs` 返回 0 并 warn；路由 `queue_not_configured` 503；cascade 缺队列时抛错保持原状。

- [ ] **Step 1: 基线确认与契约更新**

先跑 `pnpm --filter worker test -- llm-enqueue.test.ts llm-annotate.test.ts fetch-consumer.test.ts`，确认改造前全绿。`packages/worker/test/llm-enqueue.test.ts:532` 已有 `returns 0 without error when the LLM_ANNOTATE binding is missing`，它构造了真实的 human_llm 轮次与待处理 pair；把该测试中的 `enqueueLlmJobs(db, env, roundId)` 改为 `enqueueLlmJobs(db, undefined, roundId)`，作为端口契约（vitest 不做类型检查，此步不必强求红灯——行为契约由该测试的断言保证）。

- [ ] **Step 2: 消费者与生产者迁移**

- `fetch-consumer.ts`：所有 `env: Env` → `services: Services`；`createDb(env)` → `services.db`；`loadCredentialKey({ CREDENTIAL_KEY: services.config.credentialKey })`；`enqueueLlmJobs(db, services.queues.llmAnnotate, roundId)`；删除文件末尾的 CF `queue` 导出（移到 entry.ts）。
- `annotate-consumer.ts`：同样迁移；`callProvider(services, ...)`；`annotateWithWorkersAI(services.workersAi, ...)`；`routeCascadePrimaryVote(db, services.queues.llmAnnotate, job)`；删除末尾 CF `queue` 导出。
- `provider.ts`：`annotateWithWorkersAI` 第一参数类型改 `WorkersAiRunner | undefined`，内部 `ai.run(model, { messages })` 不变。
- `enqueue.ts` / `routing.ts`：签名换成上面的 `queue` 参数版；缺失分支逻辑保持原文。
- 路由调用点：`services(c).queues.searchFetch` / `.llmAnnotate` 传入；`finalizeRoundIfComplete(db, services(c).queues.llmAnnotate, roundId)`。
- `index.ts`：`queue` → `handleQueue(batch, env)`；`scheduled` → `handleScheduled(event, env, ctx)`；删除未使用的导入。

- [ ] **Step 3: 更新测试调用点**

把 `handleFetchBatch(env as Env, batch)` → `handleFetchBatch(buildServices(env as Env), batch)`；`{ ...env, DB: brokenDb }` → `{ ...buildServices(env as Env), db: brokenDb }`；`handleLlmBatch` 同理；`enqueueLlmJobs(db, env, …)` → `enqueueLlmJobs(db, buildServices(env as Env).queues.llmAnnotate, …)`；`routeCascadePrimaryVote(db, env, …)` 同理。可用 `test/helpers.ts` 增加 `export const servicesFor = (env: Env) => buildServices(env);` 统一。

- [ ] **Step 4: 全量测试 + 提交**

Run: `pnpm --filter worker test`
Expected: PASS（重点：fetch-consumer、llm-annotate、llm-enqueue、llm-routing、cascade 套件）。

```bash
git add packages/worker/src packages/worker/test
git commit -m "refactor(worker): move queues and workers ai behind runtime ports"
```

---

### Task 8: 原生 SQL 收拢到 `db/dialect.ts`

**Files:**
- Create: `packages/worker/src/db/dialect.ts`
- Modify: `packages/worker/src/routes/tasks.ts`（:325）
- Modify: `packages/worker/src/routes/exam.ts`（:347）
- Modify: `packages/worker/src/routes/judgments.ts`（:61）
- Modify: `packages/worker/src/routes/tokens.ts`（:61）
- Modify: `packages/worker/src/routes/members.ts`（:214）
- Modify: `packages/worker/src/llm/annotate-consumer.ts`（:322）
- Modify: `packages/worker/src/llm/routing.ts`（:370）
- Test: 现有 `tasks`、`exam`、`judgments`、`tokens`/`api-token-auth`、`members`、`llm-*` 套件

**Interfaces:** `db/dialect.ts` 逐条导出（SQL 原文一字不改，仅换参数入口）：

```ts
export async function claimAssignmentSlot(
  db: DrizzleDb, assignmentId: string, pairId: string, userId: string,
): Promise<number>;
export async function claimAssignmentSubmission(
  db: DrizzleDb, assignmentId: string, userId: string,
): Promise<boolean>;
export async function insertApiTokenWithinLimit(db: DrizzleDb, args: {
  id: string; tenantId: string; userId: string; name: string;
  tokenHash: string; prefix: string; createdAtSeconds: number;
}): Promise<number>;
export async function disableMemberWithAdminGuard(db: DrizzleDb, args: {
  id: string; tenantId: string; name?: string;
}): Promise<number>;
export async function insertLlmVoteIfEligible(db: DrizzleDb, args: {
  id: string; pairId: string; llmConfigId: string;
  grade: number; reason: string; confidence: number | null;
  jobId: string; roundId: string; attempts: number;
}): Promise<void>;
export async function insertCascadeJobIfEligible(db: DrizzleDb, job: {
  id: string; roundId: string; pairId: string; llmConfigId: string;
  promptVersion: number; model: string; promptTemplate: string;
}): Promise<void>;
```

- `exam.ts` 与 `judgments.ts` 的提交声明 UPDATE 是同一条 SQL，共用 `claimAssignmentSubmission`。
- `tasks.ts` 的 `insertClaim` 迁为 `claimAssignmentSlot`。

- [ ] **Step 1: 落 `dialect.ts` 并迁调用点**

把 7 处 `db.run(sql\`…\`)` 原样搬入；调用方改为调用函数并保持返回值用法（`changes > 0` 等）。删除调用方不再使用的 `sql` import（若同文件还有其他 `sql` 片段则保留）。

- [ ] **Step 2: 验证并全量测试**

Run: `grep -rn "\.run(sql" packages/worker/src --include="*.ts"`
Expected: 只命中 `src/db/dialect.ts`。

Run: `pnpm --filter worker test`
Expected: PASS。

- [ ] **Step 3: 提交**

```bash
git add packages/worker/src/db/dialect.ts packages/worker/src/routes packages/worker/src/llm
git commit -m "refactor(worker): consolidate raw sql into the dialect module"
```

---

### Task 9: 时间戳默认值改为应用层生成

**Files:**
- Modify: `packages/worker/src/db/schema.ts`（`createdAt`/`updatedAt` helper）
- Modify: `packages/worker/src/db/schema-judging.ts`（helper + 行内默认值）
- Modify: `packages/worker/src/db/schema-query-sets.ts`（helper）
- Test: `packages/worker/test/schema-defaults.test.ts`

**Interfaces:** 三个 schema 文件中所有 `.default(sql\`(unixepoch())\`)` 改为 `.$defaultFn(() => new Date())`；若文件内 `sql` 不再使用则删除 import。

- [ ] **Step 1: 写回归护栏测试（改造前后都必须绿）**

本 Task 是行为保持的可移植性改造：DB 既有 DDL 默认值仍会兜底，因此下面的测试在改造前也会通过，它守的是"改造后仍由应用层正确填值"。真正的强制检查是 Step 3 的 `grep` 与 Task 10 的边界脚本规则。

`packages/worker/test/schema-defaults.test.ts`：

```ts
/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { eq } from "drizzle-orm";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createDb } from "../src/db/client";
import { tenants } from "../src/db/schema";
import type { Env } from "../src/env";

describe("created_at defaults", () => {
  it("fills created_at when the insert omits it", async () => {
    const db = createDb(env as unknown as Env);
    const id = crypto.randomUUID();
    await db.insert(tenants).values({ id, name: "clock" });
    const [row] = await db.select().from(tenants).where(eq(tenants.id, id));
    expect(row.createdAt).toBeInstanceOf(Date);
    expect(Math.abs(Date.now() - row.createdAt.getTime())).toBeLessThan(60_000);
  });

  it("keeps an explicit created_at", async () => {
    const db = createDb(env as unknown as Env);
    const id = crypto.randomUUID();
    const stamp = new Date("2025-01-02T03:04:05Z");
    await db.insert(tenants).values({ id, name: "explicit", createdAt: stamp });
    const [row] = await db.select().from(tenants).where(eq(tenants.id, id));
    expect(row.createdAt.getTime()).toBe(stamp.getTime());
  });
});
```

Run: `pnpm --filter worker test -- schema-defaults.test.ts`
Expected: PASS（护栏就位；改造后必须仍 PASS）。

- [ ] **Step 2: 改 schema**

三个文件的 `createdAt`/`updatedAt` helper 与行内默认值统一改 `.$defaultFn(() => new Date())`。

- [ ] **Step 3: 验证并全量测试**

Run: `grep -rn "unixepoch" packages/worker/src/db/schema*.ts`
Expected: 无输出。

Run: `pnpm --filter worker test`
Expected: PASS（重点：demo seed、bootstrap、迁移测试）。

- [ ] **Step 4: 提交**

```bash
git add packages/worker/src/db/schema.ts packages/worker/src/db/schema-judging.ts packages/worker/src/db/schema-query-sets.ts packages/worker/test/schema-defaults.test.ts
git commit -m "refactor(worker): generate timestamp defaults in the application layer"
```

---

### Task 10: 边界收口（中性 Bindings + 检查脚本 + CI）

**Files:**
- Modify: `packages/worker/src/runtime/context.ts`（`Bindings: Record<string, unknown>`）
- Modify: `packages/worker/src/runtime/app.ts`、`packages/worker/src/index.ts`（去掉残留 `Env` 引用，适配器处单点 cast）
- Modify: `packages/worker/src/env.ts`（删除从未使用的 `ASSETS`）
- Create: `packages/worker/scripts/check-boundary.mjs`
- Modify: `packages/worker/package.json`（`check:boundary` script）
- Modify: `.github/workflows/ci.yml`（test job 增加 boundaries 步骤）
- Test: 全量套件 + 检查脚本

**Interfaces:**
- `AppEnv = { Bindings: Record<string, unknown>; Variables: AuthVariables & { services: Services } }`
- `src/index.ts` 保留唯一一处 `buildServices(bindings as unknown as Env)`。
- `check-boundary.mjs` 规则（逐文件读 `src/**/*.ts`；`src/env.ts`、`src/index.ts` 整体跳过；`src/adapters/cloudflare/**` 仅豁免平台字面量规则）：
  1. 禁止 `@cloudflare/`（`src/adapters/cloudflare/**` 豁免）；
  2. 禁止 `c.env.`（`src/adapters/cloudflare/**` 豁免）；
  3. 禁止 `db.batch(`（仅 `src/db/unit-of-work.ts` 豁免，适配器不豁免）；
  4. 禁止 `.run(sql`（仅 `src/db/dialect.ts` 豁免，适配器不豁免）；
  5. 禁止 `unixepoch()`：仅允许 `src/db/dialect.ts` 与两处存量嵌入 SQL（`src/judging/reuse.ts`、`src/routes/invalidations.ts`，Postgres 专项，见 spec §7）；其余任何位置新增即失败；
  6. 有违规时打印 `file:line: rule` 并 `process.exit(1)`；无违规打印 `boundary check passed`。
- 脚本需带 fixture 测试（`scripts/check-boundary.test.mjs`，`node --test`，无新依赖）。

- [ ] **Step 1: 切换 Bindings 为中性类型**

改 `runtime/context.ts` 并删掉 `runtime/**` 对 `Env` 的 import；`runtime/app.ts` 的 `buildServices` 参数保持 `Record<string, unknown>`。编译错误即为残留清单，逐项改完。

- [ ] **Step 2: 加检查脚本并接入**

创建脚本；`package.json` 增加 `"check:boundary": "node scripts/check-boundary.mjs"` 与 `"check:boundary:test": "node --test scripts/check-boundary.test.mjs"`；CI `.github/workflows/ci.yml` 的 `test` 与 tag `deploy` job 均运行这两条命令。

- [ ] **Step 3: 验证**

Run: `pnpm --filter worker check:boundary`
Expected: `boundary check passed`。

Run: `pnpm --filter worker test`
Expected: PASS。

Run: `pnpm -r test`
Expected: PASS（web/mcp 不受影响）。

- [ ] **Step 4: 提交**

```bash
git add packages/worker/src packages/worker/scripts/check-boundary.mjs packages/worker/package.json .github/workflows/ci.yml
git commit -m "refactor(worker): enforce the platform boundary in ci"
```

---

## P1 完成定义

- `grep -rn "createDb(c.env)\|c.env\.\|@cloudflare/" packages/worker/src --include="*.ts"` 只命中 `src/adapters/cloudflare/**`、`src/env.ts`、`src/index.ts`。
- `grep -rn "db.batch(" packages/worker/src` 只命中 `src/db/unit-of-work.ts`。
- `grep -rn "\.run(sql" packages/worker/src` 只命中 `src/db/dialect.ts`。
- `grep -rn "unixepoch" packages/worker/src/db/schema*.ts` 无输出（`db/dialect.ts` 与 `judging/reuse.ts`、`routes/invalidations.ts` 的存量嵌入 SQL 豁免，留给 Postgres 专项）。
- `pnpm -r test` 与 `pnpm --filter worker check:boundary` 全绿。
- 线上 Demo 无需改动即可部署（无迁移、无 wrangler 配置变更）。
