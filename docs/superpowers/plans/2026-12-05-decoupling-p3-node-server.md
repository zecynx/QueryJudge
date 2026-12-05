# P3 实施计划：`packages/server` + Docker 自部署

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增 `packages/server`，用普通 Node 进程跑完整 QueryJudge（better-sqlite3、进程内队列执行器、调度器、静态资源），并产出根级多阶段 Dockerfile，使 `docker run` 一条命令成为自部署首要路径；Cloudflare 部署保持不变。

**Architecture:** 复用 P1/P2 的端口-适配器边界。`core` 已提供 `createApp`、`Services` 端口、`Database`（`unitOfWork`/`runSql`/`allSql`）和结构化队列消费者。`server` 实现 Node 版 `Database`（better-sqlite3 + 同步事务）、`SessionStore`（SQLite 表）、`PasswordHasher`（同一 `argon2-wasm-edge` wasm，参数不变）、两个 `JobQueue`（进程内派发 + 重试 + 启动恢复）以及两个定时任务（每小时自愈、demo 每日重播种）。HTTP 层用 `@hono/node-server` 挂载 core app，再追加静态资源与 SPA fallback。

**Tech Stack:** Node 22、`@hono/node-server` 2、better-sqlite3 13、drizzle-orm 0.45（better-sqlite3 驱动 + migrator）、`argon2-wasm-edge` 1.0.23、esbuild 0.28、Vitest 4、Docker（`node:22-bookworm-slim`）。

**Spec:** `docs/superpowers/specs/2026-12-05-cloudflare-decoupling-design.md`（§2 目标、§5 目标结构、§6.1–6.8 端口、§8 P3、§9 风险、§10 留给实现者的决定）

## Global Constraints

- 行为冻结：HTTP 路径/响应形状/错误码、队列消息体、`ack`/`retry` 语义、cron 时间、demo 行为均不得改变；本计划只新增 Node 适配器与部署物。
- `core/src/**` 不得出现 `@cloudflare/`、`c.env.`、`db.batch(`、`.run(sql`、`drizzle-orm/d1`；`unixepoch()` 仅允许 `src/db/dialect.ts`、`src/judging/reuse.ts`、`src/routes/invalidations.ts`。
- `packages/core/drizzle` 仍是唯一主 schema/迁移目录；本计划**不新增迁移**。Node 会话表由 server 适配器用幂等 DDL 自建（见 Ruling R1）。
- 队列消息体不变：搜索抓取 `{ round_id, query_id }`；LLM `{ kind: "pair", round_id, pair_id, llm_config_id, job_id }` / `{ kind: "golden", run_id, golden_task_id }`。
- argon2id 参数固定：`t=3, m=65536, p=1, hashLength=32, saltLength=16`；Node 实现必须能验证 Cloudflare 实现产生的哈希。
- Node 运行时依赖只允许：`@hono/node-server`、`better-sqlite3`、`drizzle-orm`、`argon2-wasm-edge`、`@queryjudge/core`。
- 端口默认 3000；数据默认 `./data/queryjudge.db`；Docker 数据卷 `/data`。
- `pnpm -r --workspace-concurrency=1 test` 必须全绿；core/worker/server `tsc --noEmit` 干净；`wrangler deploy --dry-run` 仍通过。
- 不做 tag / push，除非用户明确要求。
- 非目标：`npx`/npm bin 分发、docker-compose、镜像推送（P4）、Postgres、前端功能改动。

## Rulings

- **R1 会话表归属 server，不新增 core 迁移。** 会话在 Cloudflare 上是 KV、在 Node 上是 SQLite，属于平台适配器；`sessions` 表由 server 启动时 `CREATE TABLE IF NOT EXISTS` 建，避免把平台存储塞进 D1 共享 schema。（对已批准设计的偏离：原话是"新增迁移 0017"；理由是可逆、D1 零变化。若判为错，代价是 Node 会话表游离在 drizzle 迁移体系外，P5 Postgres 时随适配器重写。）
- **R2 队列恢复用启动扫描，不做常驻轮询。** 正常投递靠进程内派发 + `retry()`；进程崩溃后启动时扫描 `fetch_jobs`/`llm_jobs` 的 `pending` 行重投一次。与 Cloudflare "队列耗尽后由手动 retry 端点清理" 的语义一致，避免常驻扫描与在途消息重复消费。
- **R3 打包用 esbuild bundle，仅 `better-sqlite3` 外置。** `core` 的 `exports` 指向 TS 源码，Node 无法直接跑；bundle 成 `dist/server.mjs` 后运行时只依赖原生模块。`argon2-wasm-edge` 打进 bundle，wasm 文件仍从 `node_modules` 解析。
- **R4 `pnpm deploy --legacy --prod` 生成运行时目录。** pnpm 10 在未开启 `inject-workspace-packages` 时要求 `--legacy`；已探针验证可用。
- **R5 静态资源顺序：core 路由 → 静态中间件 → SPA fallback（排除 `/api/`）。** 未知 `/api/*` 必须保持 core 的 404（不返回 `index.html`）；worker 当前也是默认 404，不新增 JSON 错误体。
- **R6 `workers_ai` provider 实现本轮不搬。** 它在 core 里只经 `WorkersAiRunner` 端口调用，没有 `@cloudflare/*` 依赖；Node 端 `workersAi: undefined`，该 provider 按现有逻辑降级为 `not_configured`。把实现搬到 worker 是 P4 的清理项，不影响平台中立。

## Review Focus

1. **空库首次启动**：数据库文件不存在、目录不存在时，进程自动建目录、跑完 17 个迁移、`GET /api/setup/status` 返回 `{ needsSetup: true }`，随后首个注册用户成功建租户。
2. **API 与 SPA 共存**：`/api/*` 的未知路径返回 JSON 404；`/assets/*` 返回真实文件与正确 Content-Type；`/projects/123` 这类前端路由返回 `index.html`。
3. **崩溃恢复**：job 行已写入但消息未消费时进程被杀；重启后启动扫描把 pending 行重新投递，不丢任务、不重复终态。
4. **并发上限**：同一时刻在执行的队列任务数不超过 `SCORING_CONCURRENCY`（默认 2），`setImmediate` 批量 send 不会突破。
5. **密码跨实现**：Cloudflare 侧生成的 argon2id 哈希能在 Node 侧验证通过；参数漂移会让固定向量测试失败。
6. **凭证密钥缺失**：`CREDENTIAL_KEY` 未设置时启动不崩溃，`Services.config.credentialKey` 为 `undefined`，相关接口维持 503 `encryption_not_configured`。

---

## 目标文件结构

```
packages/server/
  package.json
  tsconfig.json
  vitest.config.ts
  src/
    index.ts                  # bin 入口：loadConfig → startServer → 信号处理
    config.ts                 # 环境变量解析与默认值
    db/sqlite.ts              # better-sqlite3 打开、pragma、迁移、Database 端口
    adapters/passwords.ts
    adapters/sessions.ts
    adapters/queue.ts
    adapters/scheduler.ts
    runtime/services.ts       # buildServices（装配 Services）
    runtime/bootstrap.ts      # startServer/close（可测试）
    http/app.ts               # createHttpApp：core app + 静态 + SPA fallback
  test/
    config.test.ts
    db.test.ts
    passwords.test.ts
    sessions.test.ts
    queue.test.ts
    scheduler.test.ts
    http.test.ts
    bootstrap.test.ts
Dockerfile                    # 根级
.dockerignore                 # 根级
```

---

### Task 1: 硬化 `Database` 端口（core）

**Files:**
- Modify: `packages/core/src/db/database.ts`
- Modify: `packages/core/test/audit.test.ts:236,720,738`
- Create: `packages/core/test/port-surface.ts`

**Interfaces:**
- Produces:
  - `export type QueryDb = Omit<DrizzleDb, "run" | "all">;`（只读查询面，保留 Drizzle 查询构造器）
  - `export type Database = QueryDb & DatabaseOperations;`
- `DrizzleDb`、`DatabaseOperations`、`attachDatabaseOps` 形状不变；`Database` 不再可赋值给 `DrizzleDb`（`Omit` 丢失 Drizzle 的私有 `resultKind`），因此只做查询的 helper 参数应改为 `QueryDb`，拿 `Database` 的测试变量应直接标 `Database`。

- [ ] **Step 1: 写编译期失败断言**

创建 `packages/core/test/port-surface.ts`：

```ts
import { sql } from "drizzle-orm";
import type { Database } from "../src/db/database";

/** Compile-time guard: the port must not expose Drizzle's raw statement
 *  runners. `tsc --noEmit` fails if either line becomes valid again. */
export function rawRunnersAreNotOnThePort(db: Database): void {
  // @ts-expect-error raw run() is intentionally excluded from the port
  db.run(sql`select 1`);
  // @ts-expect-error raw all() is intentionally excluded from the port
  db.all(sql`select 1`);
}
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/core exec tsc --noEmit`
Expected: 两个 `Unused '@ts-expect-error' directive` 错误。

- [ ] **Step 3: 收窄类型并迁移测试中的裸调用**

`packages/core/src/db/database.ts`：

```ts
export type QueryDb = Omit<DrizzleDb, "run" | "all">;
export type Database = QueryDb & DatabaseOperations;
```

> 为什么不是单行 `Omit<...> & DatabaseOperations`：`Omit` 会丢掉 Drizzle 基类的私有 `resultKind`，导致端口类型不能再传给任何 `DrizzleDb` 参数。加入 `QueryDb` 作为查询-only 超级类型，`DrizzleDb` 与 `Database` 都可赋给它；只读 helper 用它，写入端口用 `Database`。这是类型层修正，不改变运行时。

`packages/core/test/audit.test.ts` 三处裸调用改为端口方法：
- 第 236 行的 `SELECT`：用 `allSql<{ name: string }>` 取行，断言 `rows.map((r) => r.name)`；不要依赖 D1 的 `result.results` 形状。
- 第 720 行 `CREATE TRIGGER` 与第 738 行 `DROP TRIGGER`：改为 `db.runSql(sql\`...\`)`（DDL 不读返回值）。

- [ ] **Step 4: 确认 GREEN**

Run:
```bash
pnpm --filter @queryjudge/core exec tsc --noEmit
pnpm --filter @queryjudge/core test
pnpm --filter worker exec tsc --noEmit
```
Expected: 全部通过（core 61 文件 / 887 测试）。

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/db/database.ts packages/core/test/audit.test.ts packages/core/test/port-surface.ts
git commit -m "refactor(core): hide raw statement runners from the database port"
```

---

### Task 2: server 骨架 + 配置 + SQLite 适配器 + 启动迁移

**Files:**
- Create: `packages/server/package.json`、`packages/server/tsconfig.json`、`packages/server/vitest.config.ts`
- Create: `packages/server/src/config.ts`、`packages/server/src/db/sqlite.ts`
- Create: `packages/server/test/config.test.ts`、`packages/server/test/db.test.ts`

**Interfaces:**
- Produces:
```ts
// src/config.ts
export interface ServerConfig {
  port: number;
  host: string;
  databasePath: string;
  migrationsDir: string;
  staticDir: string;
  masterKey: string;
  credentialKey?: string;
  demoMode: boolean;
  demoResetToken?: string;
  scoringConcurrency: number;
}
export function loadConfig(env?: NodeJS.ProcessEnv): ServerConfig;

// src/db/sqlite.ts
import Database from "better-sqlite3";
import type { Database as PortDatabase } from "@queryjudge/core";
export type SqliteHandle = Database.Database;
export interface SqliteDatabase { raw: SqliteHandle; db: PortDatabase; }
export function openDatabase(path: string): SqliteDatabase;
export function migrateDatabase(db: PortDatabase, migrationsDir: string): void;
```

- `package.json`（精确值）：

```json
{
  "name": "@queryjudge/server",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "license": "AGPL-3.0-or-later",
  "main": "./dist/server.mjs",
  "scripts": {
    "build": "esbuild src/index.ts --bundle --platform=node --format=esm --target=node22 --outfile=dist/server.mjs --external:better-sqlite3",
    "start": "node dist/server.mjs",
    "dev": "tsx watch src/index.ts",
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@hono/node-server": "^2.1.11",
    "@queryjudge/core": "workspace:*",
    "argon2-wasm-edge": "^1.0.23",
    "better-sqlite3": "^13.2.0",
    "drizzle-orm": "^0.45.4"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^9.6.0",
    "@types/node": "^22.15.0",
    "esbuild": "^0.28.2",
    "tsx": "^4.23.15",
    "typescript": "^5.9.3",
    "vitest": "^4.1.12"
  }
}
```

`tsconfig.json`：

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": ["node"]
  },
  "include": ["src", "test", "vitest.config.ts"]
}
```

`vitest.config.ts`：`include: ["test/**/*.test.ts"]`、`pool: "forks"`、`testTimeout: 20_000`、`hookTimeout: 30_000`（与 core 一致；不要 `setupFiles`）。

- [ ] **Step 1: 写失败测试**

`test/config.test.ts`：

```ts
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

describe("loadConfig", () => {
  it("applies the documented defaults", () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      port: 3000,
      host: "0.0.0.0",
      databasePath: "./data/queryjudge.db",
      migrationsDir: "../core/drizzle",
      staticDir: "../web/dist",
      masterKey: "",
      credentialKey: undefined,
      demoMode: false,
      scoringConcurrency: 2,
    });
  });

  it("reads overrides from the environment", () => {
    const config = loadConfig({
      PORT: "8080",
      HOST: "127.0.0.1",
      DATABASE_PATH: "/data/qj.db",
      MIGRATIONS_DIR: "/app/drizzle",
      STATIC_DIR: "/app/public",
      MASTER_KEY: "mk",
      CREDENTIAL_KEY: "ck",
      DEMO_MODE: "true",
      DEMO_RESET_TOKEN: "token",
      SCORING_CONCURRENCY: "5",
    });
    expect(config).toMatchObject({
      port: 8080,
      host: "127.0.0.1",
      databasePath: "/data/qj.db",
      migrationsDir: "/app/drizzle",
      staticDir: "/app/public",
      masterKey: "mk",
      credentialKey: "ck",
      demoMode: true,
      demoResetToken: "token",
      scoringConcurrency: 5,
    });
  });

  it("rejects a non-numeric port", () => {
    expect(() => loadConfig({ PORT: "http" })).toThrow(/PORT/);
  });

  it("rejects a non-positive concurrency", () => {
    expect(() => loadConfig({ SCORING_CONCURRENCY: "0" })).toThrow(/SCORING_CONCURRENCY/);
  });
});
```

`test/db.test.ts`：

```ts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { tenants } from "@queryjudge/core/db/schema";
import { migrateDatabase, openDatabase } from "../src/db/sqlite";

const MIGRATIONS = join(import.meta.dirname, "../../core/drizzle");
let dir: string | undefined;

function tempDb() {
  dir = mkdtempSync(join(tmpdir(), "qj-db-"));
  return openDatabase(join(dir, "queryjudge.db"));
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("sqlite database port", () => {
  it("applies every core migration and lists none pending on rerun", () => {
    const { raw, db } = tempDb();
    migrateDatabase(db, MIGRATIONS);
    const applied = raw.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number };
    expect(applied.n).toBe(17);
    expect(() => migrateDatabase(db, MIGRATIONS)).not.toThrow();
    expect((raw.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number }).n).toBe(17);
    raw.close();
  });

  it("rolls back the whole unit of work on failure", async () => {
    const { raw, db } = tempDb();
    migrateDatabase(db, MIGRATIONS);
    const id = crypto.randomUUID();
    await expect(
      db.unitOfWork((tx) => [
        tx.insert(tenants).values({ id, name: "first" }),
        tx.insert(tenants).values({ id, name: "duplicate" }),
      ]),
    ).rejects.toThrow();
    expect(await db.select().from(tenants).where(eq(tenants.id, id))).toHaveLength(0);
    raw.close();
  });

  it("maps changes and raw sql through the port", async () => {
    const { raw, db } = tempDb();
    migrateDatabase(db, MIGRATIONS);
    const id = crypto.randomUUID();
    expect(
      (await db.runSql(sql`update "tenants" set "name" = 'x' where "id" = ${id}`)).changes,
    ).toBe(0);
    const results = await db.unitOfWork((tx) => [
      tx.insert(tenants).values({ id, name: "a" }),
      tx.insert(tenants).values({ id: crypto.randomUUID(), name: "b" }),
    ]);
    expect(results).toEqual([{ changes: 1 }, { changes: 1 }]);
    expect(
      (await db.runSql(sql`update "tenants" set "name" = 'x' where "id" = ${id}`)).changes,
    ).toBe(1);
    expect(
      await db.allSql<{ name: string }>(sql`select "name" from "tenants" where "id" = ${id}`),
    ).toEqual([{ name: "x" }]);
    raw.close();
  });
});
```

- [ ] **Step 2: 确认 RED**

先建包与配置（`package.json`、`tsconfig.json`、`vitest.config.ts`）与两个测试文件，然后：
```bash
pnpm install
pnpm --filter @queryjudge/server test
```
Expected: 两个测试文件都因 `../src/config` / `../src/db/sqlite` 不存在而失败。

- [ ] **Step 3: 实现 config 与 sqlite**

`loadConfig` 规则：
- `PORT`：`Number.parseInt`，非有限正整数抛 `new Error("PORT must be a positive integer")`。
- `SCORING_CONCURRENCY`：同上，错误文案 `SCORING_CONCURRENCY must be a positive integer`。
- `HOST` 默认 `0.0.0.0`；`DATABASE_PATH` 默认 `./data/queryjudge.db`；`MIGRATIONS_DIR` 默认 `../core/drizzle`；`STATIC_DIR` 默认 `../web/dist`。
- `MASTER_KEY` 默认 `""`；空字符串的 `CREDENTIAL_KEY`/`DEMO_RESET_TOKEN` 归一为 `undefined`；`DEMO_MODE === "true"`。

`openDatabase(path)`：
```ts
mkdirSync(dirname(path), { recursive: true });
const raw = new Database(path);
raw.pragma("journal_mode = WAL");
raw.pragma("foreign_keys = ON");
raw.pragma("busy_timeout = 5000");
const orm = drizzle(raw, { schema });
return { raw, db: attachDatabaseOps(orm as unknown as DrizzleDb, ops) };
```
`ops`：
- `unitOfWork(build)`：`const statements = build(orm as unknown as DrizzleDb); if (statements.length === 0) return []; const results = raw.transaction(() => statements.map((s) => (s as unknown as { run(): { changes: number } }).run()))(); return results.map((r) => ({ changes: r.changes }));`
- `runSql(query)`：`return { changes: orm.run(query).changes }`。
- `allSql<T>(query)`：`return orm.all(query) as T[]`。

`migrateDatabase(db, dir)`：`migrate(db as unknown as BetterSQLite3Database<typeof schema>, { migrationsFolder: dir })`。

- [ ] **Step 4: 确认 GREEN**

```bash
pnpm --filter @queryjudge/server test
pnpm --filter @queryjudge/server exec tsc --noEmit
pnpm install
pnpm install --frozen-lockfile
```
Expected: 7 个测试通过；tsc 干净；第二次 `pnpm install --frozen-lockfile` 通过（lockfile 已包含新包）。

- [ ] **Step 5: 提交**

```bash
git add packages/server pnpm-lock.yaml
git commit -m "feat(server): add node package with sqlite database adapter"
```

---

### Task 3: Node 密码与会话适配器

**Files:**
- Create: `packages/server/src/adapters/passwords.ts`、`packages/server/src/adapters/sessions.ts`
- Create: `packages/server/test/passwords.test.ts`、`packages/server/test/sessions.test.ts`

**Interfaces:**
- Produces:
```ts
// passwords.ts
export const ARGON2_PARAMS: {
  timeCost: 3; memoryCost: 65536; parallelism: 1; hashLength: 32; saltLength: 16;
};
export function createPasswordHasher(): PasswordHasher;

// sessions.ts
import type { SqliteHandle } from "../db/sqlite";
export function ensureSessionSchema(raw: SqliteHandle): void;
export function createSessionStore(
  raw: SqliteHandle,
  opts?: { now?: () => number },
): SessionStore;
```

- [ ] **Step 1: 写失败测试**

`test/passwords.test.ts`：

```ts
import { describe, expect, it } from "vitest";
import { createPasswordHasher } from "../src/adapters/passwords";

// Generated with node-argon2 (same argon2id parameters) on 2026-12-05.
const CROSS_IMPL_HASH =
  "$argon2id$v=19$m=65536,t=3,p=1$MDEyMzQ1Njc4OWFiY2RlZg$b7F3faozoUf0sKEnVs+CfJ2tG7Xwrgr88cy612shric";

describe("node password hasher", () => {
  it("verifies a hash produced by another argon2id implementation", async () => {
    const hasher = createPasswordHasher();
    await expect(hasher.verify(CROSS_IMPL_HASH, "demo2026")).resolves.toBe(true);
    await expect(hasher.verify(CROSS_IMPL_HASH, "wrong")).resolves.toBe(false);
  });

  it("hashes with the pinned parameters and round-trips", async () => {
    const hasher = createPasswordHasher();
    const hash = await hasher.hash("s3cret-password");
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    await expect(hasher.verify(hash, "s3cret-password")).resolves.toBe(true);
    await expect(hasher.verify(hash, "s3cret-passwerd")).resolves.toBe(false);
  });
});
```

`test/sessions.test.ts`：

```ts
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { createSessionStore, ensureSessionSchema } from "../src/adapters/sessions";

let raw: Database.Database;
let now: number;

beforeEach(() => {
  raw = new Database(":memory:");
  ensureSessionSchema(raw);
  now = 1_000_000;
});

describe("sqlite session store", () => {
  it("round-trips values and overwrites on put", async () => {
    const store = createSessionStore(raw, { now: () => now });
    await store.put("sess:a", "one", { expirationTtl: 60 });
    expect(await store.get("sess:a")).toBe("one");
    await store.put("sess:a", "two", { expirationTtl: 60 });
    expect(await store.get("sess:a")).toBe("two");
  });

  it("treats an expired value as missing and deletes it", async () => {
    const store = createSessionStore(raw, { now: () => now });
    await store.put("sess:b", "v", { expirationTtl: 60 });
    now += 61_000;
    expect(await store.get("sess:b")).toBeNull();
    expect(raw.prepare("select count(*) as n from sessions").get()).toEqual({ n: 0 });
  });

  it("deletes values", async () => {
    const store = createSessionStore(raw, { now: () => now });
    await store.put("sess:c", "v", { expirationTtl: 60 });
    await store.delete("sess:c");
    expect(await store.get("sess:c")).toBeNull();
  });
});
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/server test`
Expected: `../src/adapters/passwords` / `../src/adapters/sessions` 不存在。

- [ ] **Step 3: 实现**

`passwords.ts`：
- 用 `createRequire(import.meta.url)` 解析 `argon2-wasm-edge/wasm/argon2.wasm` 与 `blake2b.wasm`，`readFileSync` 后 `WebAssembly.compile`，调用 `setWASMModules`，只初始化一次（`let ready: Promise<void> | undefined`）。
- `hash`：`crypto.getRandomValues(new Uint8Array(16))` 生成 salt，`argon2id({ password, salt, iterations: 3, memorySize: 65536, parallelism: 1, hashLength: 32, outputType: "encoded" })`。
- `verify`：`argon2Verify({ hash, password })`。

`sessions.ts`：
```sql
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
```
- `put`：`INSERT ... ON CONFLICT(token) DO UPDATE SET data=excluded.data, expires_at=excluded.expires_at, updated_at=excluded.updated_at`；`expirationTtl` 缺省按 7 天（`604800`）计算。
- `get`：查行；`expires_at <= now()` 时删除并返回 `null`。
- `delete`：`DELETE FROM sessions WHERE token = ?`。

- [ ] **Step 4: 确认 GREEN 并提交**

```bash
pnpm --filter @queryjudge/server test
pnpm --filter @queryjudge/server exec tsc --noEmit
git add packages/server/src/adapters packages/server/test/passwords.test.ts packages/server/test/sessions.test.ts
git commit -m "feat(server): add argon2 password and sqlite session adapters"
```

---

### Task 4: 进程内队列执行器 + 启动恢复 + 调度器

**Files:**
- Create: `packages/server/src/adapters/queue.ts`、`packages/server/src/adapters/scheduler.ts`
- Create: `packages/server/test/queue.test.ts`、`packages/server/test/scheduler.test.ts`

**Interfaces:**
- Produces:
```ts
// queue.ts
export interface QueueMessage<T> { readonly body: T; ack(): void; retry(): void; }
export interface QueueBatch<T> { readonly messages: readonly QueueMessage<T>[]; }
export interface InProcessQueue<T> extends JobQueue<T> { idle(): Promise<void>; }
export function createInProcessQueue<T>(opts: {
  consumer: (services: Services, batch: QueueBatch<T>) => Promise<void>;
  getServices: () => Services;
  concurrency: number;
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  onError?: (err: unknown) => void;
}): InProcessQueue<T>;

export function recoverPendingJobs(
  services: Services,
  queues: { searchFetch?: JobQueue<FetchMessageBody>; llmAnnotate?: JobQueue<LlmMessageBody> },
  opts?: { staleMinutes?: number; now?: () => number },
): Promise<{ searchFetch: number; llmAnnotate: number }>;

// scheduler.ts
export function nextRun(cron: string, now: Date): Date;      // 支持 "M * * * *"（每小时）与 "M H * * *"（每日）
export function startScheduler(opts: {
  onHourlyRecovery: () => Promise<void>;
  onDemoReset: () => Promise<void>;
  demoMode: boolean;
  now?: () => Date;
}): { stop(): void };
```

- `retryDelaysMs` 默认 `[0, 200, 1000]`（最多 3 次投递）；`sleep` 默认 `setTimeout` Promise。

- [ ] **Step 1: 写失败测试**

`test/queue.test.ts`（关键断言）：

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInProcessQueue, recoverPendingJobs } from "../src/adapters/queue";

function fakeServices(): Services {
  return { config: { masterKey: "", demoMode: false } } as Services;
}

describe("in-process queue", () => {
  it("delivers acked messages and stops", async () => {
    const seen: string[] = [];
    const queue = createInProcessQueue<string>({
      consumer: async (_s, batch) => {
        for (const m of batch.messages) { seen.push(m.body); m.ack(); }
      },
      getServices: fakeServices,
      concurrency: 2,
    });
    await queue.send("a");
    await queue.sendBatch([{ body: "b" }, { body: "c" }]);
    await queue.idle();
    expect(seen.sort()).toEqual(["a", "b", "c"]);
  });

  it("redelivers retried messages a bounded number of times", async () => {
    let calls = 0;
    const queue = createInProcessQueue<string>({
      consumer: async (_s, batch) => { calls += 1; batch.messages[0].retry(); },
      getServices: fakeServices,
      concurrency: 1,
      retryDelaysMs: [0, 0, 0],
      sleep: async () => {},
    });
    await queue.send("x");
    await queue.idle();
    expect(calls).toBe(3);
  });

  it("never exceeds the concurrency limit", async () => {
    let active = 0;
    let maxActive = 0;
    const queue = createInProcessQueue<number>({
      consumer: async (_s, batch) => {
        active += 1; maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1; batch.messages[0].ack();
      },
      getServices: fakeServices,
      concurrency: 2,
    });
    await queue.sendBatch(Array.from({ length: 8 }, (_, i) => ({ body: i })));
    await queue.idle();
    expect(maxActive).toBe(2);
  });
});
```

`recoverPendingJobs` 用真实 SQLite（`openDatabase` + `migrateDatabase`）插入两条 `fetch_jobs`、两条 `llm_jobs`（其中一条 `updated_at` 很新），断言只重投 stale 行且消息体形状正确。用 `services` 只填 `db`。

`test/scheduler.test.ts`：
- `nextRun("7 * * * *", new Date("2026-12-05T10:30:00Z"))` → `2026-12-05T11:07:00Z`；
- 当前正好 11:07:00 时 → 下一天 11:07（严格 `>`）。
- `nextRun("17 3 * * *", new Date("2026-12-05T04:00:00Z"))` → 次日 03:17。
- `startScheduler` 用 `vi.useFakeTimers()` + `vi.setSystemTime`，`demoMode: true` 时前进 24h 断言两个 handler 都被触发；`demoMode: false` 时不触发 demo handler；`stop()` 后不再触发。

- [ ] **Step 2: 确认 RED** → `pnpm --filter @queryjudge/server test`（模块不存在）。

- [ ] **Step 3: 实现**

`queue.ts` 要点：
- 内部 `active` 计数 + 待跑队列（FIFO）+ `pending` 总计数；`send`/`sendBatch` 每投递一个 body 就 `pending += 1`；`schedule()` 在 `active < concurrency` 时取任务执行。
- 每个投递创建 `message` 对象，`ack`/`retry` 设置布尔状态；consumer 返回后：`retried && deliverCount < retryDelaysMs.length` → `sleep(delay)` 后重新入队（`deliverCount + 1`）；否则若 `retried` 记 `onError(new Error("queue retry exhausted"))`，最后 `pending -= 1`。
- consumer 抛错视为 retry（与 handler 内 catch 等价）。
- `idle()`：循环等待直到 `queued.length === 0 && active === 0 && pending === 0`（`pending` 覆盖正在 sleep 的重试，避免 idle 提前返回）。
- `sendBatch` 每个 body 独立投递（云端是同一批，但我们的消费者逐条处理，语义等价；注释说明）。

`recoverPendingJobs`：
- `staleBefore = new Date(now() - staleMinutes*60_000)`，默认 10 分钟（复用 `STALE_PENDING_MINUTES`）。
- 查 `fetch_jobs`：`status = "pending"` 且 `updatedAt < staleBefore`，投递 `{ round_id, query_id }`。
- 查 `llm_jobs`：`status = "pending"` 且 `updatedAt < staleBefore`，投递 `{ kind: "pair", round_id, pair_id, llm_config_id, job_id: id }`。
- 队列缺失时返回 0（降级语义）。

`scheduler.ts`：
- `nextRun` 支持 `M * * * *`（每小时第 M 分）与 `M H * * *`（每日 H:M，UTC）；分钟必须是 0–59，小时必须是 0–23 或 `*`，其余字段必须是 `*`；非法格式抛错。
- `startScheduler` 用 `"7 * * * *"` 注册每小时自愈、用 `"17 3 * * *"` 注册 demo 重播种（仅 `demoMode` 为 true 时）；`setTimeout` 到 `nextRun`，触发后 `await handler()`（catch + `console.error`），再排下一次。`stop()` 清两个 timer。

- [ ] **Step 4: 确认 GREEN 并提交**

```bash
pnpm --filter @queryjudge/server test
pnpm --filter @queryjudge/server exec tsc --noEmit
git add packages/server/src/adapters/queue.ts packages/server/src/adapters/scheduler.ts packages/server/test/queue.test.ts packages/server/test/scheduler.test.ts
git commit -m "feat(server): add in-process queue executor and cron scheduler"
```

---

### Task 5: services 装配 + HTTP 服务 + 静态资源 + 生命周期

**Files:**
- Create: `packages/server/src/runtime/services.ts`、`packages/server/src/http/app.ts`、`packages/server/src/runtime/bootstrap.ts`、`packages/server/src/index.ts`
- Create: `packages/server/test/http.test.ts`、`packages/server/test/bootstrap.test.ts`、`packages/server/test/services.test.ts`

**Interfaces:**
- Produces:
```ts
// runtime/services.ts
export interface ServerRuntime {
  services: Services;
  queues: { searchFetch: InProcessQueue<FetchMessageBody>; llmAnnotate: InProcessQueue<LlmMessageBody> };
  recovery: () => Promise<void>;
}
export function buildRuntime(config: ServerConfig, db: Database, raw: SqliteHandle): ServerRuntime;

// runtime/bootstrap.ts
export interface RunningServer { port: number; url: string; close(): Promise<void>; }
export function startServer(config?: ServerConfig): Promise<RunningServer>;
```

- [ ] **Step 1: 写失败测试**

`test/http.test.ts`（用临时目录建 `public/index.html`、`public/assets/app.js`，用真实 SQLite + 迁移）：
- `GET /api/health` → 200 `{ ok: true }`。
- `GET /api/setup/status` → 200 `{ needsSetup: true }`。
- `GET /api/does-not-exist` → 404，且 body 不含 `<div id="app"></div>`（保持 core 默认 404，不能变成 SPA HTML）。
- `GET /` → 200，body 含 `<div id="app"></div>`。
- `GET /assets/app.js` → 200，`content-type` 含 `javascript`，body 为文件内容。
- `GET /projects/123` → 200，body 为 `index.html`（SPA fallback）。

`test/services.test.ts`：
- `buildRuntime(loadConfig({}), db, raw)` 的 `services.config` 映射：`credentialKey` 为 `undefined`、`demoMode` false；设置 `CREDENTIAL_KEY`/`DEMO_MODE=true` 后分别为字符串/true。
- `services.workersAi` 为 `undefined`；`services.queues.searchFetch`/`llmAnnotate` 均存在。
- 会话表已在 `buildRuntime` 后存在（`ensureSessionSchema` 被调用）。

`test/bootstrap.test.ts`：
- `startServer(config)` 用 `PORT=0`、临时 `DATABASE_PATH`、临时 `STATIC_DIR`、真实 `MIGRATIONS_DIR`。
- `fetch(`${url}/api/health`)` → 200。
- `POST /api/auth/register` body `{ email: "admin@example.com", name: "Admin", password: "password-123" }` → 200，`set-cookie` 存在。
- 带 cookie `GET /api/setup/status` → `{ needsSetup: false }`。
- `await server.close()` 后再 fetch 连接失败。
- 重启同一 `DATABASE_PATH`：`startServer` 不重复迁移报错，`GET /api/setup/status` 仍 `needsSetup: false`（数据持久化）。

- [ ] **Step 2: 确认 RED** → `pnpm --filter @queryjudge/server test`。

- [ ] **Step 3: 实现**

`runtime/services.ts`：
- 先 `ensureSessionSchema(raw)`，`const sessions = createSessionStore(raw)`。
- `let services: Services;` 两个 queue 用 `getServices: () => services` 惰性拿；consumer 直接复用 core 的 `handleFetchBatch` / `handleLlmBatch`：
  ```ts
  const searchFetch = createInProcessQueue<FetchMessageBody>({
    consumer: (s, batch) => handleFetchBatch(s, batch as FetchBatch),
    getServices: () => services,
    concurrency: config.scoringConcurrency,
  });
  ```
  LLM 队列同形（`LlmMessageBody` / `LlmBatch` / `handleLlmBatch`）。
- `services = { db, sessions, passwords: createPasswordHasher(), config: { masterKey, credentialKey, demoMode, demoResetToken }, queues: { searchFetch, llmAnnotate }, workersAi: undefined }`。
- `recovery = () => recoverPendingJobs(services, queues, { staleMinutes: 0 })`（启动时用 0，全部 pending 重投）。

`http/app.ts`：
```ts
export function createHttpApp(deps: { services: Services; staticDir: string }): Hono<AppEnv> {
  const app = createApp(() => deps.services);
  app.use("*", serveStatic({ root: deps.staticDir }));
  app.get("*", (c, next) => {
    if (c.req.path.startsWith("/api/")) return next();
    return serveStatic({ root: deps.staticDir, path: "index.html" })(c, next);
  });
  return app;
}
```
未知 `/api/*` 由 core 的 Hono 默认 404 处理；不额外加路由。若 `@hono/node-server` 的 `path` 不按 `root` 解析，改为 `serveStatic({ root: "/", path: join(deps.staticDir, "index.html") })`，但路由断言不变。

`runtime/bootstrap.ts`：
- `loadConfig()` → `openDatabase` → `migrateDatabase` → `buildRuntime` → `createHttpApp` → `serve({ fetch, port, hostname })`。
- 启动调度器：`startScheduler({ demoMode: config.demoMode, onHourlyRecovery: () => runHourlyRecovery(services.db, new Date()), onDemoReset: () => seedDemoData(services.db, services.passwords) })`。`runHourlyRecovery` / `seedDemoData` 从 `@queryjudge/core` 导入；demo handler 仅在 `demoMode` 为 true 时注册。
- `serve` 返回 node server；`close()` 先 `stop()` 调度器，再 `server.closeAllConnections?.()` 并 `await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()))`（避免 keep-alive 连接拖住关闭），再 `await runtime.queues.searchFetch.idle()` / `llmAnnotate.idle()`，最后 `raw.close()`；重复调用直接返回。
- 启动顺序：先迁移 → 建 runtime → `await runtime.recovery()` → 监听。恢复失败只 `console.error`，不阻止启动。
- `index.ts`：`const server = await startServer(); console.log(...)`；`SIGINT`/`SIGTERM` → `await server.close(); process.exit(0)`。

- [ ] **Step 4: 确认 GREEN 并提交**

```bash
pnpm --filter @queryjudge/server test
pnpm --filter @queryjudge/server exec tsc --noEmit
pnpm --filter @queryjudge/server build
git add packages/server
git commit -m "feat(server): serve the app with static assets and graceful shutdown"
```

---

### Task 6: Dockerfile、部署布局验证、CI 与文档

**Files:**
- Create: `Dockerfile`、`.dockerignore`
- Modify: `.github/workflows/ci.yml`
- Modify: `README.md`、`CONTRIBUTING.md`
- Modify: `packages/worker/package.json`（如需脚本/依赖清理，保持最小）

**Steps:**

- [ ] **Step 1: 写 Dockerfile**

```dockerfile
# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/mcp/package.json packages/mcp/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/web/package.json packages/web/package.json
COPY packages/worker/package.json packages/worker/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter web build \
 && pnpm --filter @queryjudge/server build \
 && pnpm --filter @queryjudge/server deploy --legacy --prod /out

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATABASE_PATH=/data/queryjudge.db \
    MIGRATIONS_DIR=/app/drizzle \
    STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build /out/ ./
COPY --from=build /repo/packages/server/dist ./dist
COPY --from=build /repo/packages/core/drizzle ./drizzle
COPY --from=build /repo/packages/web/dist ./public
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "dist/server.mjs"]
```

`.dockerignore`：`node_modules`、`**/node_modules`、`.git`、`.worktrees`、`**/dist`、`**/.wrangler`、`data`、`.superpowers`。

- [ ] **Step 2: 本地验证部署布局（无 Docker 也能验证）**

```bash
OUT=$(mktemp -d)
pnpm --filter web build
pnpm --filter @queryjudge/server build
pnpm --filter @queryjudge/server deploy --legacy --prod "$OUT"
cp -R packages/core/drizzle "$OUT/drizzle"
cp -R packages/web/dist "$OUT/public"
cd "$OUT"
PORT=3100 DATABASE_PATH="$OUT/data/qj.db" MIGRATIONS_DIR="$OUT/drizzle" STATIC_DIR="$OUT/public" \
  CREDENTIAL_KEY=$(openssl rand -hex 32) node dist/server.mjs &
PID=$!
sleep 2
curl -fsS http://localhost:3100/api/health
curl -fsS http://localhost:3100/ | grep -q '<div id="app">'
kill $PID
```
（脚本在本步骤临时使用，不提交。）

Expected: health `{"ok":true}`，HTML 命中，退出码 0。

- [ ] **Step 3: CI 增加 server 与 Docker 门禁**

在 `test` 与 tag `deploy` job 的现有门禁后追加：
```yaml
- run: pnpm --filter @queryjudge/server exec tsc --noEmit
```
新增独立 job：
```yaml
  docker:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: docker build -t queryjudge:ci .
      - run: |
          docker run -d --name queryjudge-ci -p 3000:3000 \
            -e CREDENTIAL_KEY=$(openssl rand -hex 32) \
            -v queryjudge-ci-data:/data queryjudge:ci
          for i in $(seq 1 30); do curl -fsS http://localhost:3000/api/health && break; sleep 1; done
          curl -fsS http://localhost:3000/ | grep -q '<div id="app"></div>'
          docker logs queryjudge-ci
          docker rm -f queryjudge-ci
```
`test`/`deploy` 的递归 `pnpm -r test` 自动包含 server 测试；core 边界门禁不变。

- [ ] **Step 4: 文档**

- `README.md` 顶部"快速开始"改为 **Docker 一行起**：
  ```bash
  docker run -d --name queryjudge -p 3000:3000 \
    -v queryjudge-data:/data \
    -e CREDENTIAL_KEY=$(openssl rand -hex 32) \
    ghcr.io/<owner>/queryjudge:latest
  ```
  （镜像名用占位 `<owner>`，直到 P4 推送；同时给 `docker build -t queryjudge .` 本地构建路径。）
  说明首次访问 → 注册首个管理员；`/data` 持久化；`CREDENTIAL_KEY` 用途与"不设置则搜索源/LLM 凭证接口返回 503"。
- 新增"Node 自部署（server）"章节：环境变量表（PORT/HOST/DATABASE_PATH/MIGRATIONS_DIR/STATIC_DIR/CREDENTIAL_KEY/DEMO_MODE/DEMO_RESET_TOKEN/SCORING_CONCURRENCY）、迁移自动执行、本地开发命令。
- 原 Cloudflare 内容降级为"官方 Demo 部署（Cloudflare）"章节，保留现有 wrangler 步骤。
- 架构图/monorepo 说明加 `packages/server`。
- `CONTRIBUTING.md`：包列表、测试命令加 server、Docker 构建命令、本地"无 Docker 的部署布局验证"命令。

- [ ] **Step 5: 验证并提交**

```bash
pnpm -r --workspace-concurrency=1 test
pnpm --filter @queryjudge/core exec tsc --noEmit
pnpm --filter worker exec tsc --noEmit
pnpm --filter @queryjudge/server exec tsc --noEmit
pnpm --filter @queryjudge/core check:boundary
pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
pnpm --filter worker exec wrangler deploy --dry-run --outdir /private/var/folders/ns/jwtkglbn4mg6mljwm9tq9k0h0000gn/T/opencode/wrangler-p3
```
Expected: 全绿；Docker 镜像由 CI 的 `docker` job 验证（本机无 Docker）。

```bash
git add Dockerfile .dockerignore .github/workflows/ci.yml README.md CONTRIBUTING.md
git commit -m "feat(server): add docker image and document node self-hosting"
```

---

### Task 7: 发布 2.3.0 与终验

**Files:**
- Modify: `CHANGELOG.md`

**Steps:**

- [ ] **Step 1: CHANGELOG**

在 `## [2.2.1]` 之上新增 `## [2.3.0] - 2026-12-05`：

- 新增 `packages/server`：Node 22 + `@hono/node-server` + better-sqlite3，进程内自带 API、队列执行器、调度器与静态资源服务
- 平台中立 `Database` 端口收窄，隐藏 Drizzle 裸 `run`/`all`（core）
- Node 会话存储（SQLite，适配器自建表）、argon2 跨实现兼容（固定向量测试）、崩溃后启动重投 pending 作业
- 根级多阶段 Dockerfile：`docker run -v queryjudge-data:/data -p 3000:3000` 一条命令自部署；CI 增加镜像构建与容器健康检查
- Cloudflare 部署保持不变，仅作为官方 Demo

- [ ] **Step 2: 全量终验**

```bash
pnpm install --frozen-lockfile
pnpm -r --workspace-concurrency=1 test
pnpm --filter @queryjudge/core exec tsc --noEmit
pnpm --filter worker exec tsc --noEmit
pnpm --filter @queryjudge/server exec tsc --noEmit
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
pnpm --filter worker exec wrangler deploy --dry-run --outdir /private/var/folders/ns/jwtkglbn4gm6mljwm9tq9k0h0000gn/T/opencode/wrangler-p3-final
git diff -M --summary v2.2.1..HEAD -- packages/core/drizzle
```
Expected：测试全绿；tsc 干净；边界通过；17 个迁移；dry-run 成功；迁移目录无内容修改。

- [ ] **Step 3: 提交**

```bash
git add CHANGELOG.md
git commit -m "docs: release 2.3.0"
```

停止。不 tag、不 push、不合并，等用户指令。

---

## 完成定义

- `packages/server` 可在普通 Node 22 下启动：自动建库、跑 17 个迁移、服务 API/静态资源、进程内执行队列与 cron。
- `docker build` 成功，`docker run` 后 `/api/health` 与首页可用；CI 的 `docker` job 绿。
- Cloudflare worker 行为不变：worker 测试、边界门禁、`wrangler deploy --dry-run` 全绿。
- 会话、队列恢复、并发上限、密码跨实现、空库首启、API/SPA 路由均有测试覆盖。
- 文档以 Docker 自部署为首要路径，Cloudflare 降为官方 Demo 章节。
