# P2 拆包实施计划：`packages/core`

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `packages/worker` 里的领域逻辑、Hono 路由、端口定义、drizzle schema 与迁移迁入新的 `packages/core`，让 core 在普通 Node.js 下可编译、可测试、零 Cloudflare 依赖；worker 只剩 Cloudflare 适配器与入口，Demo 部署与全部 HTTP/队列/cron 契约保持不变。

**Architecture:** 沿用 P1 的端口-适配器边界。`core` 只依赖 `hono`/`drizzle-orm`/`zod` 与 Web 标准 API；`Database = DrizzleDb & DatabaseOperations` 把 `unitOfWork`/`runSql`/`allSql` 作为数据库端口，D1 适配器映射到 `db.batch`/`db.run`，Node 端将来映射到事务。`worker` 保留 `index.ts`、`env.ts`、`adapters/cloudflare/**`、D1 的 `db/client.ts`，通过 `@queryjudge/core` 装配 app。测试基建拆成两套：core 用普通 vitest + better-sqlite3（用 D1-over-better-sqlite3 的测试适配器复用现有 D1 API 测试），worker 只保留 6 个适配层 miniflare 测试。

**Tech Stack:** pnpm workspace、TypeScript 5.9、Hono 4、drizzle-orm 0.45、Zod 4、Vitest 4、better-sqlite3 13、`@miniflare/d1` 2.14（仅测试用）、Cloudflare Workers/D1/KV/Queues/Cron、wrangler 4。

**Spec:** `docs/superpowers/specs/2026-12-05-cloudflare-decoupling-design.md`（§5 目标结构、§6.8 测试基建、§8 P2）

## Global Constraints

- 行为冻结：P2 不得改变 HTTP 路径/响应形状/错误码、队列消息体与 ack/retry 语义、cron 字符串与 gating、demo 行为。
- 不新增迁移；`drizzle/` 下的 SQL 与 `meta/` 只能整体移动，文件内容一字不改。
- `core/src/**` 不得出现：`@cloudflare/`、`c.env.`、`db.batch(`、`.run(sql`、`drizzle-orm/d1`；`unixepoch()` 仅允许 `src/db/dialect.ts`、`src/judging/reuse.ts`、`src/routes/invalidations.ts`（P1 留存的 Postgres 专项）。
- `core` 的运行时依赖只能是 `hono`、`drizzle-orm`、`zod`、`@hono/zod-validator`；Cloudflare/Node 驱动只出现在各自的适配器或测试支持里。
- `worker` 只保留：`src/index.ts`、`src/env.ts`、`src/adapters/cloudflare/**`、`src/db/client.ts`、`src/wasm.d.ts`。
- 测试：`core` 用普通 Node vitest；`worker` 用现有 `@cloudflare/vitest-pool-workers` 小套件。`pnpm -r --workspace-concurrency=1 test` 必须全绿。
- Demo 必须仍可部署：`pnpm --filter worker exec wrangler deploy --dry-run` 与 `wrangler d1 migrations list queryjudge --local` 必须通过。
- 不做 tag / push，除非用户在计划完成后明确要求。

## Review Focus

1. **拆包后的 Demo 部署**：wrangler 能否从 workspace 解析 `@queryjudge/core` 的 TS 源码，以及 `migrations_dir = "../core/drizzle"` 是否仍能找到全部 17 个迁移。验证：T2 运行 `wrangler deploy --dry-run` + `wrangler d1 migrations list --local`。
2. **core 平台边界**：拆分后 core 不能重新引入 Cloudflare/D1 类型或 `db.batch`/原生 SQL。验证：T1 的 `check:boundary` 与 fixture 测试（含 `drizzle-orm/d1` 规则）。
3. **HTTP 契约等价**：app 装配、路由挂载顺序、中间件顺序、错误处理搬迁后不得变化。验证：T2 迁移后原 worker 路由测试仍全绿；T3 同一批测试在 core Node 环境再全绿。
4. **测试基建拆分后的语义**：core 测试必须在普通 Node 下跑真实迁移，不依赖 workerd/Miniflare 全局；D1 失败注入测试仍能通过 `prepare`/`batch` 代理工作。验证：T3 `pnpm --filter @queryjudge/core test` 与 `pnpm -r test`。
5. **迁移与 schema 单一来源**：`core/drizzle` 是唯一迁移目录，core 测试与 worker 部署读同一套文件；`applyD1Migrations` 幂等。验证：T1/T3 的 migration-*、schema-* 测试与 `wrangler d1 migrations list --local`。

## 目标文件结构

```
packages/
  core/                    # 新增，private，AGPL-3.0-or-later
    package.json
    tsconfig.json
    vitest.config.ts
    drizzle.config.ts
    drizzle/               # 从 packages/worker/drizzle 整体移动
    scripts/
      check-boundary.mjs
      check-boundary.test.mjs
    src/
      index.ts             # 对外 barrel
      runtime/{services,context,app}.ts
      db/{database,dialect,schema,schema-judging,schema-query-sets}.ts
      audit/ auth/ connector/ crypto/ demo/ export/ judging/ llm/
      middleware/ routes/ validation.ts
    test/
      helpers.ts
      support/{d1,db,migrations}.ts
      *.test.ts            # 除 worker 适配层测试外的全部原测试
  worker/                  # 只剩 Cloudflare 适配器与入口
    src/
      index.ts
      env.ts
      wasm.d.ts
      db/client.ts         # D1 drizzle + Database 端口装配
      adapters/cloudflare/{entry,passwords,services}.ts
    test/                  # 适配层小套件：services/session/crypto/demo-reset/recovery/smoke
    vitest.config.ts       # 迁移目录指向 ../core/drizzle
    wrangler.toml          # migrations_dir = "../core/drizzle"
  web/                     # 不动
  mcp/                     # 不动
```

## 测试基建决策（T1/T3 落地）

core 测试要复用现有 30+ 个依赖 D1 API（`prepare/bind/all/first/batch`、SQL 触发器、失败注入代理）的测试，因此 core 的测试适配器使用 **`@miniflare/d1` 的 `D1Database` + `D1DatabaseAPI`（底层 better-sqlite3）**，再用 `drizzle-orm/d1` 构造测试用 drizzle 实例。这样：

- 测试在普通 Node vitest 中运行，不启动 workerd；迁移由 core 自己的 `applyD1Migrations` 执行同一套 `core/drizzle` SQL。
- 现有 raw-SQL/失败注入测试只改 import 与类型，不改断言与注入逻辑。
- `drizzle-orm/d1` 只出现在 `core/test/**`，不进 `core/src`，边界脚本只扫 `src`。

Node 原生 `better-sqlite3` 事务端口（P3 的 server 适配器）在 P3 单独验证；P2 不实现 server。

---

### Task 1: core 包骨架 + 数据库端口 + 测试 DB + 边界门禁

**Files:**
- Create: `packages/core/package.json`、`packages/core/tsconfig.json`、`packages/core/vitest.config.ts`
- Create: `packages/core/src/db/database.ts`、`packages/core/src/index.ts`
- Move: `packages/worker/src/db/schema.ts`、`schema-judging.ts`、`schema-query-sets.ts` → `packages/core/src/db/`（`db/dialect.ts` 暂留 worker，Task 2 与 `auth/api-token` 一起移动）
- Move: `packages/worker/drizzle/` → `packages/core/drizzle/`；`packages/worker/drizzle.config.ts` → `packages/core/drizzle.config.ts`
- Delete: `packages/worker/src/db/unit-of-work.ts`（能力并入 `Database.unitOfWork`）
- Create: `packages/core/test/support/{d1,db,migrations}.ts`、`packages/core/test/database.test.ts`
- Create: `packages/core/scripts/check-boundary.mjs`、`check-boundary.test.mjs`
- Modify: `packages/worker/src/db/client.ts`、`runtime/services.ts`、`runtime/context.ts`、`db/dialect.ts` 的所有调用方（`unitOfWork`/`ReturnType<typeof createDb>`）
- Modify: `packages/worker/wrangler.toml`、`packages/worker/vitest.config.ts`、`packages/worker/package.json`
- Modify: `pnpm-workspace.yaml`（better-sqlite3 构建白名单）、`pnpm-lock.yaml`

**Interfaces:**
- Produces（后续任务依赖的精确形状）：

```ts
// packages/core/src/db/database.ts
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import type { BatchItem } from "drizzle-orm/batch";
import type { SQLWrapper } from "drizzle-orm";
import type * as schema from "./schema";

export type DrizzleDb = BaseSQLiteDatabase<"sync" | "async", unknown, typeof schema>;
export interface UnitOfWorkResult { changes: number }
export interface DatabaseOperations {
  unitOfWork(build: (tx: DrizzleDb) => readonly BatchItem<"sqlite">[]): Promise<UnitOfWorkResult[]>;
  runSql(query: SQLWrapper): Promise<{ changes: number }>;
  allSql<T = unknown>(query: SQLWrapper): Promise<T[]>;
}
export type Database = DrizzleDb & DatabaseOperations;
export function attachDatabaseOps(db: DrizzleDb, ops: DatabaseOperations): Database;
```

- `Services.db` 与 `dbFor(c)` 的返回类型改为 `Database`；路由里的 `type Db = ReturnType<typeof createDb>` 改为 `type Db = Database`。

- [ ] **Step 1: 创建 core 包与配置**

`packages/core/package.json`（版本/许可/脚本固定如下；`exports` 的 `./*` 让 worker 能深导入 TS 源码）：

```json
{
  "name": "@queryjudge/core",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "license": "AGPL-3.0-or-later",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": {
    ".": "./src/index.ts",
    "./*": "./src/*.ts"
  },
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit",
    "check:boundary": "node scripts/check-boundary.mjs",
    "check:boundary:test": "node --test scripts/check-boundary.test.mjs"
  },
  "dependencies": {
    "@hono/zod-validator": "^0.9.1",
    "drizzle-orm": "^0.45.4",
    "hono": "^4.13.0",
    "zod": "^4.6.7"
  },
  "devDependencies": {
    "@miniflare/d1": "2.14.4",
    "@types/better-sqlite3": "^9.6.0",
    "@types/node": "^22.15.0",
    "better-sqlite3": "^13.2.0",
    "drizzle-kit": "^0.31.11",
    "typescript": "^5.9.3",
    "vitest": "^4.1.12"
  }
}
```

`packages/core/tsconfig.json`：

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

`packages/core/vitest.config.ts`：

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    pool: "forks",
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
```

- [ ] **Step 2: 安装依赖并允许 better-sqlite3 构建**

在 `pnpm-workspace.yaml` 追加：

```yaml
onlyBuiltDependencies:
  - better-sqlite3
```

运行 `pnpm install`，确认 lockfile 更新且 `node -e "require('better-sqlite3')"`（在 `packages/core` 下）能加载原生模块。

- [ ] **Step 3: 移动 schema/dialect/drizzle 并写失败测试**

```bash
mkdir -p packages/core/src/db
git mv packages/worker/src/db/schema.ts packages/core/src/db/schema.ts
git mv packages/worker/src/db/schema-judging.ts packages/core/src/db/schema-judging.ts
git mv packages/worker/src/db/schema-query-sets.ts packages/core/src/db/schema-query-sets.ts
git mv packages/worker/drizzle packages/core/drizzle
git mv packages/worker/drizzle.config.ts packages/core/drizzle.config.ts
git rm packages/worker/src/db/unit-of-work.ts
```

写 `packages/core/test/database.test.ts`：用 `./support/db` 的 `createTestDb()`（返回 `{ env, db }`）验证：

```ts
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { tenants } from "../src/db/schema";
import { createTestDb } from "./support/db";

const testDb = createTestDb();

beforeAll(async () => {
  await testDb.migrate();
});

describe("Database port", () => {
  it("returns one change count per unit-of-work statement", async () => {
    const results = await testDb.db.unitOfWork((tx) => [
      tx.insert(tenants).values({ id: crypto.randomUUID(), name: "a" }),
      tx.insert(tenants).values({ id: crypto.randomUUID(), name: "b" }),
    ]);
    expect(results).toEqual([{ changes: 1 }, { changes: 1 }]);
  });

  it("rolls back the whole unit of work when one statement fails", async () => {
    const id = crypto.randomUUID();
    await expect(
      testDb.db.unitOfWork((tx) => [
        tx.insert(tenants).values({ id, name: "first" }),
        tx.insert(tenants).values({ id, name: "duplicate" }),
      ]),
    ).rejects.toThrow();
    expect(await testDb.db.select().from(tenants).where(eq(tenants.id, id))).toHaveLength(0);
  });

  it("round-trips raw SQL through runSql/allSql", async () => {
    const id = crypto.randomUUID();
    const changed = await testDb.db.runSql(
      testDb.sql`UPDATE "tenants" SET "name" = 'raw' WHERE "id" = ${id}`,
    );
    expect(changed.changes).toBe(0); // no row yet
    await testDb.db.insert(tenants).values({ id, name: "x" });
    expect(
      (await testDb.db.runSql(testDb.sql`UPDATE "tenants" SET "name" = 'raw' WHERE "id" = ${id}`)).changes,
    ).toBe(1);
    expect(
      await testDb.db.allSql<{ name: string }>(testDb.sql`SELECT "name" FROM "tenants" WHERE "id" = ${id}`),
    ).toEqual([{ name: "raw" }]);
  });
});
```

运行 `pnpm --filter @queryjudge/core test`，预期失败：`../src/db/database` / `./support/db` 不存在。

- [ ] **Step 4: 实现 `db/database.ts` 与测试支持**

实现 Step 3 的 Interfaces。`attachDatabaseOps` 用 `Object.assign(db, ops) as Database`。

`packages/core/test/support/d1.ts`：

```ts
import Database from "better-sqlite3";
import { D1Database, D1DatabaseAPI } from "@miniflare/d1";

export type TestD1Database = InstanceType<typeof D1Database>;

export function createTestD1(): TestD1Database {
  const raw = new Database(":memory:");
  raw.pragma("foreign_keys = ON");
  return new D1Database(new D1DatabaseAPI(raw as never)) as TestD1Database;
}
```

`packages/core/test/support/migrations.ts`：读 `../../drizzle/meta/_journal.json`，按 `idx` 排序；每个 `tag` 读 `../../drizzle/<tag>.sql`，按 `--> statement-breakpoint` 切分并 trim/filter；导出 `TEST_MIGRATIONS: { name: string; queries: string[] }[]` 与 `applyD1Migrations(db, migrations, table = "d1_migrations")`（建表、查已应用、按 migration 用一个 `db.batch([...queries, insert])` 应用）。`applyD1Migrations` 的 batch 必须原子。

`packages/core/test/support/db.ts`：`createTestDb()` 返回 `{ env: { DB: d1 }, db, sql, migrate }`；`db` 用 `drizzle(d1 as never, { schema })` + `attachDatabaseOps`，`unitOfWork` 用 `(db as DrizzleD1Database).batch(...)` 映射 `meta.changes`，`runSql` 映射 `db.run(...).meta.changes`，`allSql` 用 `db.all<T>(q)`；`migrate()` 调 `applyD1Migrations(env.DB, TEST_MIGRATIONS)`。

- [ ] **Step 5: 替换 worker 的 `unitOfWork` 与 `Db` 别名**

按以下机械规则改（用 `rg` 核对为 0）：

- 所有 `from "../db/schema"` / `"../db/schema-judging"` / `"../db/schema-query-sets"`（worker `src` 与 `test`）→ `from "@queryjudge/core/db/..."`。`../db/dialect` 本 Task 保持不变（仍在 worker）。
- `unitOfWork(db, (tx) => …)` → `db.unitOfWork((tx) => …)`；删除 `unit-of-work` import。共 14 处：`demo/seed-base.ts`（2）、`judging/reuse.ts`（2）、`judging/finalize.ts`（2）、`routes/{query-sets,projects,judgments,arbitration,members,rounds,auth,invalidations}.ts`（各 1，invalidations 2）。
- `batchInChunks(db, build)` 内部改 `await db.unitOfWork((tx) => chunk.map((b) => b(tx)))`，`db: Database`。
- `type Db = ReturnType<typeof createDb>` / `db: ReturnType<typeof createDb>` → `type Db = Database` / `db: Database`（18 处）；删除对应的 `createDb` type import，改 import `Database`。
- 凡是函数体会调用 `db.unitOfWork` 的函数，参数类型必须是 `Database`（否则 `DrizzleDb` 上没有该方法）：`batchInChunks`、`wipeDemoTenant`、`seedDemoBase`/`seedDemoRounds`/`seedDemoData`、`finalize` 的内部 helper、`reuse` 的两个导出函数。调用方传 `Database` 即可。
- `db/client.ts` 临时 `export type { Database, DrizzleDb } from "@queryjudge/core/db/database";`，让本 Task 仍在 worker 的文件从 `../db/client` 拿到这两个类型；Task 2 移动文件时统一改为 `../db/database`。
- `db/dialect.ts` 本 Task 仍留在 worker，继续用 `db.run(sql\`…\`)` 与 `result.meta.changes`；Task 2 随 core 迁移时再改为 `runSql`/`allSql`（避免本 Task 同时搬 `auth/api-token`）。
- `runtime/services.ts`：`import type { Database } from "../db/database"; db: Database`。
- `runtime/context.ts`：`dbFor(c): Database`。
- `db/client.ts` 改为适配器：`const db = drizzle(env.DB, { schema }); return attachDatabaseOps(db, { unitOfWork, runSql, allSql })`；`unitOfWork` 用 `db.batch` 并映射 `meta.changes`；`createDb(env: Env): Database`。为减少本 Task 的改动面，`db/client.ts` 可临时 `export type { DrizzleDb } from "@queryjudge/core/db/database";`，让仍写 `import type { DrizzleDb } from "../db/client"` 的文件继续编译；Task 2 移动这些文件时再统一改为 `../db/database`。
- 所有仍引用 `../db/client` 类型的地方改为 `Database`；`db/client` 只保留 `createDb` 适配器与上述临时类型 re-export。
- 测试 `packages/worker/test/unit-of-work.test.ts`（本 Task 仍在 worker）：`unitOfWork(db, (tx) => …)` → `db.unitOfWork((tx) => …)`，删除 `../src/db/unit-of-work` import。

验证：`rg "unitOfWork\\(" packages/worker/src` 只命中 `db.unitOfWork` 定义/调用；`rg "ReturnType<typeof createDb>" packages/worker/src` 无输出。

- [ ] **Step 6: 更新迁移目录引用**

- `packages/worker/wrangler.toml`：`migrations_dir = "../core/drizzle"`。
- `packages/worker/vitest.config.ts`：`readD1Migrations(path.join(dirname, "../core/drizzle"))`。
- `packages/core/drizzle.config.ts`：`schema: "./src/db/schema.ts"`、`out: "./drizzle"`。

- [ ] **Step 7: 边界脚本 + fixture 测试**

`packages/core/scripts/check-boundary.mjs` 扫描 `packages/core/src/**/*.ts`，规则：

1. `@cloudflare/` 禁止；
2. `c.env.` 禁止；
3. `db.batch(` 禁止；
4. `.run(sql` 禁止；
5. `unixepoch()` 只允许 `src/db/dialect.ts`、`src/judging/reuse.ts`、`src/routes/invalidations.ts`；
6. `drizzle-orm/d1` 禁止。

违规输出 `file:line: rule` 并 exit 1；通过输出 `boundary check passed`。fixture 测试覆盖每条规则的通过/失败，含「dialect 里的 unixepoch 通过」「reuse/invalidations 的 unixepoch 通过」「新增 route unixepoch 失败」「`drizzle-orm/d1` 失败」。

- [ ] **Step 8: 验证并提交**

```bash
pnpm --filter @queryjudge/core test
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
pnpm --filter worker test
pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
pnpm --filter worker exec wrangler deploy --dry-run --outdir /private/var/folders/ns/jwtkglbn4mg6mljwm9tq9k0h0000gn/T/opencode/wrangler-p2-t1
```

Expected：core 3 个 DB 测试通过；worker 全绿；迁移列出 17 个；dry-run 成功。

```bash
git add -A
git commit -m "refactor(core): extract the database port into packages/core"
```

---

### Task 2: 迁移其余 core 源码，worker 变为薄适配器

**Files:**
- Move（`packages/worker/src/<dir>` → `packages/core/src/<dir>`，整体）：`audit/`、`auth/`、`connector/`、`crypto/`、`demo/`、`export/`、`judging/`、`llm/`、`middleware/`、`routes/`、`runtime/`、`validation.ts`
- Move: `packages/worker/src/db/dialect.ts` → `packages/core/src/db/dialect.ts`（与 `auth/` 同任务，才能改 `runSql`）
- Keep in worker: `src/index.ts`、`src/env.ts`、`src/wasm.d.ts`、`src/db/client.ts`、`src/adapters/cloudflare/**`
- Modify: `packages/core/src/index.ts`（barrel）、`packages/worker/package.json`、`packages/worker/src/{index,env,db/client}.ts`、`packages/worker/src/adapters/cloudflare/{entry,services}.ts`
- Move tests? **否**。本 Task 测试仍留在 `packages/worker/test`，只改 import 路径；测试基建拆分在 Task 3。
- Modify: 所有 `packages/worker/test/**` 与剩余 `packages/worker/src/**` 的 import 路径。

**Interfaces:**
- `@queryjudge/core` barrel（worker 只经此或 `@queryjudge/core/<path>` 访问）：

```ts
export { createApp } from "./runtime/app";
export { services, dbFor, withServices } from "./runtime/context";
export type { AppEnv } from "./runtime/context";
export type { Services, CoreConfig, SessionStore, PasswordHasher, JobQueue, WorkersAiRunner } from "./runtime/services";
export type { Database, DrizzleDb, UnitOfWorkResult, DatabaseOperations } from "./db/database";
export { attachDatabaseOps } from "./db/database";
export { handleFetchBatch, finalizeRoundIfComplete } from "./judging/fetch-consumer";
export type { FetchMessageBody, FetchBatch } from "./judging/fetch-consumer";
export { handleLlmBatch } from "./llm/annotate-consumer";
export type { LlmMessageBody, LlmBatch } from "./llm/annotate-consumer";
export { seedDemoData } from "./demo/seed";
export { seedDemoBase } from "./demo/seed-base";
export { runHourlyRecovery } from "./judging/recovery";
export { DEMO_RESET_CRON, isDemoMode } from "./demo/gate";
```

- `worker` 的 `package.json` 增加 `"@queryjudge/core": "workspace:*"`；可删除不再直接使用的 `@hono/zod-validator`/`hono`/`zod`，保留 `drizzle-orm` 与 `argon2-wasm-edge`。

- [ ] **Step 1: 移动源码**

```bash
mkdir -p packages/core/src
for d in audit auth connector crypto demo export judging llm middleware routes runtime; do
  git mv "packages/worker/src/$d" "packages/core/src/$d"
done
git mv packages/worker/src/validation.ts packages/core/src/validation.ts
git mv packages/worker/src/db/dialect.ts packages/core/src/db/dialect.ts
```

移动后 `packages/worker/src` 只应剩：`index.ts`、`env.ts`、`wasm.d.ts`、`db/client.ts`、`adapters/cloudflare/**`。

- [ ] **Step 2: 改 core 内部 import**

- 所有 core 文件里的 `from "../db/client"` → `from "../db/database"`；`import type { DrizzleDb }` 保留/改从 `../db/database`。
- 删除对 `../db/unit-of-work` 的 import（Task 1 已并入 `db.unitOfWork`）。
- `db/dialect.ts`（现在 core）：6 处 `db.run(sql\`…\`)` → `db.runSql(sql\`…\`)`，返回 `result.changes`；参数类型 `DrizzleDb` → `Database`。
- **所有** `.run(sql` 与 `.meta.changes` / `db.all(sql` 站点迁到端口（不只 dialect）：`rg "\\.run\\(sql|\\.meta\\.changes|db\\.all\\(" packages/core/src` 必须为空。已知站点：`db/dialect.ts`（6）、`judging/finalize.ts`、`judging/recovery.ts`（2）、`judging/round-status.ts`、`routes/tokens.ts`、`judging/breaker.ts`（`allSql`）。这是 Task 1 中性 `DrizzleDb` 引入的 11 个 tsc 错误的收口点。
  - Drizzle query-builder 的条件 UPDATE（finalize/round-status/recovery/tokens）**不要**改写成原生 SQL：改用 `.returning({ id: <table>.id })`，用返回行数判断 `changes`。语义等价、D1 与 SQLite 都支持，且保持类型安全。
  - 只有本来就是原生 SQL 的站点用 `runSql`/`allSql`；不要在 core 里按驱动分支读 `.meta.changes`。
- core 内相对路径其余不变（整目录一起移动）。
- `runtime/services.ts` 的 `db: Database`、`runtime/context.ts` 的 `dbFor: Database`（Task 1 已完成，确认）。

- [ ] **Step 3: worker 适配器与入口改从 core 导入**

`packages/worker/src/index.ts`：

```ts
import type { Env } from "./env";
import { handleQueue, handleScheduled } from "./adapters/cloudflare/entry";
import { buildServices } from "./adapters/cloudflare/services";
import { createApp, type FetchMessageBody } from "@queryjudge/core";

const app = createApp((bindings) => buildServices(bindings as unknown as Env));
export { app };
export default {
  fetch: app.fetch,
  queue: (batch, env) => handleQueue(batch as MessageBatch<FetchMessageBody>, env),
  scheduled: (event, env, ctx) => handleScheduled(event, env, ctx),
} satisfies ExportedHandler<Env>;
```

- `env.ts` 的 `FetchMessageBody`/`LlmMessageBody` 改从 `@queryjudge/core`（或 `@queryjudge/core/judging/fetch-consumer`）导入。
- `adapters/cloudflare/services.ts` 的 `Services`/`JobQueue` 等从 `@queryjudge/core` 导入；`createDb` 仍从 `../../db/client`。
- `adapters/cloudflare/entry.ts` 的 `handleFetchBatch`/`handleLlmBatch`/`seedDemoData`/`runHourlyRecovery`/`isDemoMode`/`DEMO_RESET_CRON` 从 `@queryjudge/core` 导入。
- `db/client.ts` 的 schema/Database 类型从 `@queryjudge/core/db/...` 导入。

- [ ] **Step 4: 批量改 worker 测试与剩余 src 的 import**

对 `packages/worker/test/**` 与 `packages/worker/src/**` 中仍指向已移动路径的 import，按映射替换：

| 原路径 | 新路径 |
|---|---|
| `../src/audit/...` | `@queryjudge/core/audit/...` |
| `../src/auth/...` | `@queryjudge/core/auth/...` |
| `../src/connector/...` | `@queryjudge/core/connector/...` |
| `../src/crypto/...` | `@queryjudge/core/crypto/...` |
| `../src/demo/...` | `@queryjudge/core/demo/...` |
| `../src/export/...` | `@queryjudge/core/export/...` |
| `../src/judging/...` | `@queryjudge/core/judging/...` |
| `../src/llm/...` | `@queryjudge/core/llm/...` |
| `../src/middleware/...` | `@queryjudge/core/middleware/...` |
| `../src/routes/...` | `@queryjudge/core/routes/...` |
| `../src/runtime/...` | `@queryjudge/core/runtime/...` |
| `../src/validation` | `@queryjudge/core/validation` |

保持不变：`../src/env`、`../src/index`、`../src/adapters/cloudflare/...`、`../src/db/client`、`../src/db/schema` 已在 Task 1 改为 core 的除外（`../src/db/schema` 也应已指向 core）。

- [ ] **Step 5: 验证并提交**

```bash
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
rg "\.run\(sql|\.meta\.changes|db\.all\(" packages/core/src
pnpm --filter worker test
pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
pnpm --filter worker exec wrangler deploy --dry-run --outdir /private/var/folders/ns/jwtkglbn4mg6mljwm9tq9k0h0000gn/T/opencode/wrangler-p2-t2
pnpm --filter web test
```

Expected：worker 全绿（此时测试仍跑 Miniflare/D1）；boundary 通过；migrations 列出 17 个；dry-run 成功；web 不受影响。

```bash
git add -A
git commit -m "refactor(core): move the application and routes into packages/core"
```

---

### Task 3: 拆分测试基建，core 测试改为普通 Node vitest

**Files:**
- Create: `packages/core/test/helpers.ts`（完整兼容层）
- Modify: `packages/core/test/support/{d1,db,migrations}.ts`（若 Task 1 已建则扩展）
- Move: `packages/worker/test/*.test.ts` → `packages/core/test/`，**保留**以下 6 个在 worker：`services.test.ts`、`session.test.ts`、`crypto.test.ts`、`demo-reset.test.ts`、`recovery.test.ts`、`smoke.test.ts`
- Move: `packages/worker/test/helpers.ts` → worker 版保留（适配层夹具），core 版新建
- Modify: 所有移动后的 core 测试 import/类型
- Modify: `packages/worker/vitest.config.ts`（迁移目录）、`packages/worker/tsconfig.json`
- Modify: pre-existing tsc 错误（`src/judging/resample-core.ts` nullability、`test/demo-seed-cascade.test.ts` unknown JSON）并在 core/worker `package.json` 增加 `typecheck`

**Interfaces（`packages/core/test/helpers.ts` 必须导出，测试从 `./helpers` 导入）：**
```ts
export type Env = {
  DB: TestD1Database;
  SESSIONS: SessionStore;
  MASTER_KEY: string;
  CREDENTIAL_KEY?: string;
  SEARCH_FETCH?: JobQueue<FetchMessageBody>;
  LLM_ANNOTATE?: JobQueue<LlmMessageBody>;
  AI?: { run(model: string, input: { messages: { role: string; content: string }[] }): Promise<unknown> };
  DEMO_MODE?: string;
  DEMO_RESET_TOKEN?: string;
  TEST_MIGRATIONS: { name: string; queries: string[] }[];
};
export const env: Env;
export const app: Hono<AppEnv>;
export const SELF: { fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> };
export type { DrizzleDb } from "../src/db/database";
export function createDb(env?: Pick<Env, "DB">): Database;
export function servicesFor(env: Env): Services;
export async function applyD1Migrations(db: Env["DB"], migrations: Env["TEST_MIGRATIONS"], table?: string): Promise<void>;
export const testPasswordHasher: PasswordHasher;
export async function qualifyRater(db: Database, projectId: string, userId: string): Promise<void>;
export async function makeQualifiedRater(db: Database, sessions: SessionStore, opts: { email: string; tenantId: string; projectId: string; role?: MembershipRole }): Promise<{ userId: string; cookie: string }>;
```

- [ ] **Step 1: 实现 helpers**

- `env.DB = createTestD1()`；`env.SESSIONS` 用内存 Map 实现 `SessionStore`（`get/put/delete`，字符串值，忽略 TTL；session 的单测留在 worker）。
- 默认 `SEARCH_FETCH`/`LLM_ANNOTATE` 提供记录型 fake `JobQueue`（`send`/`sendBatch` 收集消息，不消费）；测试显式设 `undefined` 时映射为 `undefined`。
- `testPasswordHasher.hash = async (p) => "test$" + p`，`verify` 做等值比较（core 路由测试不校验 argon2 格式；argon2 兼容测试留在 worker）。
- `createDb(envLike)` 用 `drizzle(envLike.DB as never, { schema })` + D1 的 `attachDatabaseOps`（`batch`→`meta.changes`、`run`→`meta.changes`、`all`）。每次调用新建实例，支持 `{ ...env, DB: brokenProxy }` 注入。
- `servicesFor(envLike)` 映射：`db: createDb(envLike)`、`sessions: envLike.SESSIONS`、`passwords: testPasswordHasher`、`config`、`queues`、`workersAi: envLike.AI ? { run: (m, i) => envLike.AI!.run(m, i) } : undefined`。
- `app = createApp((bindings) => servicesFor(bindings as Env))`；`SELF.fetch = (input, init) => app.request(input, init, env)`。这样 `app.request(url, init, DEMO_ENV)` 的既有用法不变。

- [ ] **Step 2: 移动测试文件**

```bash
cd packages/worker/test
for f in *.test.ts; do
  case "$f" in
    services.test.ts|session.test.ts|crypto.test.ts|demo-reset.test.ts|recovery.test.ts|smoke.test.ts) ;;
    *) git mv "$f" "../../core/test/$f" ;;
  esac
done
```

- [ ] **Step 3: 机械改 import 与类型**

对 `packages/core/test/*.test.ts`：

1. 删除 `/// <reference types="@cloudflare/vitest-pool-workers/types" />`。
2. `import type { D1Migration } from "@cloudflare/vitest-pool-workers";` → 删除（`TEST_MIGRATIONS` 类型已在 `Env`）。
3. `from "cloudflare:test"` → `from "./helpers"`。
4. 删除整段 `declare global { namespace Cloudflare { interface Env { ... } } }`。
5. `import type { Env } from "../src/env";` → `from "./helpers"`。
6. `import { createDb } from "../src/db/client";` → `from "./helpers"`（连同 `type DrizzleDb`）。
7. `import { app } from "../src/index";` → `from "./helpers"`。
8. `import { argon2PasswordHasher } from "../src/adapters/cloudflare/passwords";` → 删除；调用点 `argon2PasswordHasher` → `testPasswordHasher`（从 `./helpers` 导入）。
9. `@queryjudge/core/...` → 相对路径 `../src/...`（例如 `@queryjudge/core/db/schema` → `../src/db/schema`）。
10. `as unknown as Ai` → `as unknown as NonNullable<Env["AI"]>`（共 2 处）。
11. `D1Database` / `D1PreparedStatement` 类型标注 → `Env["DB"]` / `Parameters<Env["DB"]["prepare"]>` 或直接去掉显式标注（失败注入函数返回 `Env["DB"]`）。
12. `unit-of-work.test.ts`：`unitOfWork(db, (tx) => ...)` → `db.unitOfWork((tx) => ...)`，删除 `../src/db/unit-of-work` import。
13. `llm-annotate.test.ts` / `queue-not-configured.test.ts`：`buildServices` 改从 `./helpers` 的 `servicesFor` 或 core 内部实现取等价的 `buildServices`（core 测试不通过 worker 适配器）。`queue-not-configured` 的「缺失绑定映射」断言改为直接构造 `Services` 后断言 `queues` 映射（`servicesFor({ ...env, SEARCH_FETCH: undefined, LLM_ANNOTATE: undefined })`）。

- [ ] **Step 4: worker 适配层测试收口**

- `packages/worker/test/helpers.ts` 保留 `servicesFor(env)`（`buildServices`）与 `makeQualifiedRater`，import 改 `@queryjudge/core/...`。
- 6 个保留测试的 import：`../src/auth/session` → `@queryjudge/core/auth/session`；`../src/index` 保持；`../src/adapters/...` 保持；`../src/db/schema` → `@queryjudge/core/db/schema`。
- `packages/worker/vitest.config.ts` 的迁移目录改为 `../core/drizzle`。
- 删除 worker 中已不再使用的测试依赖（`drizzle-kit` 可留；`@cloudflare/vitest-pool-workers`/`workers-types` 必留）。

- [ ] **Step 5: 修复类型错误**

修复全部 tsc 错误（不得用 `@ts-ignore`），包括 P1 遗留与 Task 1 中性 `DrizzleDb` 暴露的站点：`src/judging/resample-core.ts` 的 `string | null` 收窄、`test/demo-seed-cascade.test.ts` 的 `unknown` JSON 解析、`test/audit.test.ts` 对 raw `db.run` 结果的 `.meta.changes` 读取（改为 typed `runSql` 或显式断言）。给 core/worker 的 `package.json` 增加 `"typecheck": "tsc --noEmit"`。

- [ ] **Step 6: 验证并提交**

```bash
pnpm --filter @queryjudge/core test
pnpm --filter @queryjudge/core exec tsc --noEmit
pnpm --filter worker test
pnpm --filter worker exec tsc --noEmit
pnpm -r --workspace-concurrency=1 test
```

Expected：core 除 6 个适配层测试外的全部测试通过；worker 6 个测试通过；`pnpm -r test` 全绿；两个 tsc 无错误。若个别 core 测试依赖 Miniflare 的每测试存储隔离，改为显式清理该测试写入的行或使用唯一 id，不得改断言。

```bash
git add -A
git commit -m "test(core): run the application suite in plain node"
```

---

### Task 4: CI、边界门禁与文档收口

**Files:**
- Modify: `.github/workflows/ci.yml`
- Modify: `README.md`、`CONTRIBUTING.md`
- Verify: `packages/worker/scripts/deploy.sh`（应当无需改动：它经 `wrangler.toml` 找迁移目录）
- Modify: `packages/worker/package.json`（清理未用依赖/脚本）
- Delete: `packages/worker/scripts/check-boundary.mjs`、`check-boundary.test.mjs`（已由 core 的脚本取代；worker 此时只剩适配器）
- Create/Modify: `packages/core/README.md`（简短包说明，可选）

**Steps:**
- [ ] **Step 1: CI**

`test` 与 tag `deploy` job 都执行：

```yaml
- run: pnpm -r --workspace-concurrency=1 test
- run: pnpm --filter @queryjudge/core check:boundary
- run: pnpm --filter @queryjudge/core check:boundary:test
- run: pnpm --filter @queryjudge/core exec tsc --noEmit
- run: pnpm --filter worker exec tsc --noEmit
- run: pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
```

`deploy` job的 `pnpm --filter web build` 与迁移/部署顺序不变；`wrangler` 从 `packages/worker/wrangler.toml` 的 `../core/drizzle` 读取迁移。

- [ ] **Step 2: 文档**

- 删除 `packages/worker/scripts/check-boundary*` 与 worker `package.json` 的 `check:boundary*` 脚本；CI 只保留 core 的门禁。
- `README.md`：monorepo 结构改为 `core`（领域 + HTTP + schema/迁移）、`worker`（Cloudflare 适配器）、`web`；所有 `packages/worker/drizzle` 路径改 `packages/core/drizzle`；`packages/worker/src/...` 的 schema 路径改 `packages/core/src/...`；架构图标注 core/worker。
- `CONTRIBUTING.md`：迁移/schema 路径、测试命令（core 普通 vitest、worker miniflare 小套件）、边界检查命令。
- 检查 `packages/worker/scripts/deploy.sh` 与任何 CI/README 中的 `packages/worker/drizzle` 残留并更新（deploy.sh 预期无需改动）。

- [ ] **Step 3: 验证并提交**

```bash
pnpm -r --workspace-concurrency=1 test
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
pnpm --filter worker exec wrangler deploy --dry-run --outdir /private/var/folders/ns/jwtkglbn4mg6mljwm9tq9k0h0000gn/T/opencode/wrangler-p2-t4
```

```bash
git add -A
git commit -m "docs: document the core/worker split and gate it in ci"
```

---

### Task 5: 发布 2.2.0 与整分支终验

**Files:**
- Modify: `CHANGELOG.md`
- Modify: `docs/superpowers/plans/2026-12-05-decoupling-p2-core-package.md`（勾选完成项，可选）

**Steps:**
- [ ] **Step 1: CHANGELOG**

在 `## [2.1.1]` 之上增加 `## [2.2.0] - 2026-12-05`，条目：拆出 `@queryjudge/core`（领域/HTTP/schema/迁移）、worker 变薄适配器、`Database` 端口（unitOfWork/runSql/allSql）、core 测试迁到普通 Node + better-sqlite3、边界门禁扩展（禁 `drizzle-orm/d1`/`db.batch`/`.run(sql`）、行为冻结与迁移不变。

- [ ] **Step 2: 全量终验**

```bash
pnpm install --frozen-lockfile
pnpm -r --workspace-concurrency=1 test
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
pnpm --filter @queryjudge/core exec tsc --noEmit
pnpm --filter worker exec tsc --noEmit
pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
pnpm --filter worker exec wrangler deploy --dry-run --outdir /private/var/folders/ns/jwtkglbn4mg6mljwm9tq9k0h0000gn/T/opencode/wrangler-p2-final
git diff -M --summary v2.1.1..HEAD -- packages/core/drizzle packages/worker/drizzle
```

最后一条必须只显示 `rename packages/worker/drizzle/<file> => packages/core/drizzle/<file> (100%)`，不得有内容修改。

- [ ] **Step 3: 提交发布**

```bash
git add CHANGELOG.md
git commit -m "docs: release 2.2.0"
```

停止。合并到 main、打 `v2.2.0` tag、推送，等待用户明确指令。

---

## 完成定义

- `packages/core` 存在，`core/src` 零 Cloudflare 依赖，边界脚本 + fixture 测试通过。
- `packages/worker` 只剩入口、Env、Cloudflare 适配器与 D1 客户端。
- `core/drizzle` 是唯一迁移目录；`wrangler d1 migrations list --local` 列出全部 17 个迁移。
- `pnpm -r --workspace-concurrency=1 test` 全绿：core 普通 Node vitest、worker 适配层 miniflare、web、mcp。
- `wrangler deploy --dry-run` 成功。
- `core`/`worker` 的 `tsc --noEmit` 无错误。
- 行为冻结：HTTP、队列、cron、demo、错误码与迁移内容均未改变。
