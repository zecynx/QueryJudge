# P5 Postgres 方言 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让同一套 QueryJudge core 与同一个 Docker 镜像既跑 SQLite（默认）又跑 Postgres（`DATABASE_URL`），HTTP 契约、队列、cron、Demo 行为不变。

**Architecture:** core 保持一份逻辑源；`packages/core/dialect/pg/db/` 覆盖 5 个方言文件，构建时组装成 `.build/core-pg/src` 并单独类型检查/打包；server 用 opener 注入选择 SQLite 或 PG，镜像内两个入口按 `DATABASE_URL` 选择。PG 用自己的 drizzle schema、迁移目录和 `SERIALIZABLE` + 重试来保持现有并发不变量。

**Tech Stack:** TypeScript 5.9、Node 22、Drizzle ORM 0.45、`pg` 8、drizzle-kit 0.31、Postgres 17、Vitest 4、esbuild、GitHub Actions。

**Spec:** `docs/superpowers/specs/2026-12-06-p5-postgres-dialect-design.md`

## Prerequisites

- Node 22 + pnpm 10（仓库标准）。
- SQLite 路径无需额外依赖。
- **PG 任务需要 `PG_TEST_URL`**，指向一个可建 schema 的 Postgres 数据库（CI 用 `postgres:17` service）。本机当前没有 Postgres/Docker；执行前二选一：`brew install postgresql@17` 并起一个临时实例，或允许把分支推到 GitHub 让 `pg` job 跑。没有 `PG_TEST_URL` 时 `test:pg` 必须**失败退出**，不得静默跳过。
- Docker 相关验证只能在 CI 做。

## Global Constraints

- `/api` 与 `/v1` 的路径、响应形状、错误码、队列消息体、ack/retry、cron、demo 行为一字不改。
- Cloudflare/D1 路径零改动：`packages/worker`、`wrangler*`、`packages/core/src/db/dialect` 的 SQLite 行为保持。
- 不新增 SQLite 迁移；`packages/core/drizzle` 不动。PG 迁移只写入新的 `packages/core/drizzle-pg`。
- 方言差异只允许出现在 `packages/core/dialect/pg/db/*`、`packages/server/src/db/postgres.ts` 及其会话适配器。
- core 不得出现 `if (dialect === "pg")`；不得在 5 个方言文件之外新增 `unixepoch(` / `RANDOM(`。
- PG schema 类型映射固定为：`text`（JSON 仍 text）/ `integer`（0/1 标志仍 integer）/ `real` → `double precision` / 时间戳 → `timestamptz(3)`？见 Task 3 的最终值：`timestamptz`，`precision: 0`，`mode: "date"`，且 `text` 列 `COLLATE "C"`。
- 写路径使用 `SERIALIZABLE` + 有界重试（默认 6 次尝试；SQLSTATE `40001`/`40P01`），不得为了 PG 放宽现有不变量。
- 唯一约束错误必须通过方言中立的 `isUniqueViolation` 分类，重复邮箱仍 409，重复认领仍幂等。
- 时间戳统一秒精度；`$defaultFn` 用 `dbNow()`，避免 PG 四舍五入与 SQLite 截断在 `.5s` 处差一秒。
- PG 表必须有与 SQLite 迁移等价的 SQL 默认值（裸 SQL 依赖它们）。
- 每个 task 结束提交一次；每步验证都要给出实际命令与输出。
- 不 tag、不 push，除非用户明确要求。

## Review Focus

1. **并发不变量**：assignment 名额/`seq`、token 上限、最后管理员、LLM 投票去重、reuse/invalidation 条件写在 PG 并发下仍成立。→ Task 5（适配器测试）、Task 7（HTTP 并发用例）。
2. **唯一约束分类**：重复邮箱/邀请返回 409，重复认领与重复 resample/arbitration 保持幂等，PG 与 SQLite 一致。→ Task 2（分类器）、Task 7（端点）。
3. **时间戳秒精度与“最新快照”**：`createdAt.getTime()` 相等决胜在 PG 上选出与 SQLite 相同的行。→ Task 1（`dbNow`）、Task 3（precision 0）、Task 7（排序/快照用例）。
4. **裸 SQL 的默认值**：`insertCascadeJobIfEligible` 等省略列的插入在 PG 上不因缺默认值失败。→ Task 3（schema 默认值）、Task 5（插入测试）。
5. **覆盖层真的生效**：PG 测试跑的是 `.build/core-pg`，不是悄悄回退到 SQLite 表/`unixepoch()`。→ Task 4（构建/类型检查）、Task 7（PG 专属断言）。

---

### Task 1: 秒精度时间源与方言中立批量别名

**Files:**
- Create: `packages/core/src/db/time.ts`
- Create: `packages/core/test/time.test.ts`
- Modify: `packages/core/src/db/schema.ts`、`schema-judging.ts`、`schema-query-sets.ts`
- Modify: `packages/core/src/db/database.ts`
- Modify: `packages/core/src/demo/seed-base.ts:56`、`packages/core/src/routes/query-sets.ts:446`

**Interfaces:**
- Produces: `export function dbNow(): Date`（整秒、UTC 毫秒对齐）；`export type DatabaseBatch = BatchItem<"sqlite">`（PG 覆盖版为 `BatchItem<"pg">`）。
- Consumes: `drizzle-orm/sqlite-core`/`drizzle-orm/batch` 现有类型。

- [ ] **Step 1: 写失败测试**

`packages/core/test/time.test.ts`：

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { dbNow } from "../src/db/time";

describe("dbNow", () => {
  afterEach(() => vi.useRealTimers());

  it("truncates to whole seconds", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T10:00:00.789Z"));
    expect(dbNow().toISOString()).toBe("2026-12-06T10:00:00.000Z");
  });
});
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/core test -- time`
Expected: FAIL — 找不到 `../src/db/time`。

- [ ] **Step 3: 实现**

`packages/core/src/db/time.ts`：

```ts
/** Whole-second Date. SQLite stores unix seconds and PG timestamptz is
 *  declared with precision 0; truncating here keeps both dialects equal. */
export function dbNow(): Date {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}
```

三个 schema 文件的 8 处 `.$defaultFn(() => new Date())` 改为 `.$defaultFn(dbNow)`（加 `import { dbNow } from "./time";`）。

`database.ts`：`import type { BatchItem } from "drizzle-orm/batch";` 已存在；新增

```ts
export type DatabaseBatch = BatchItem<"sqlite">;
```

并把 `unitOfWork` 的 `build` 返回类型改为 `readonly DatabaseBatch[]`。`seed-base.ts:56` 的 `StatementBuilder` 与 `query-sets.ts:446` 的局部类型改用 `DatabaseBatch`。

- [ ] **Step 4: 确认 GREEN + 全量 SQLite**

Run: `pnpm --filter @queryjudge/core test && pnpm --filter @queryjudge/core exec tsc --noEmit`
Expected: core 全绿；tsc 干净。再跑一次 `pnpm -r --workspace-concurrency=1 test` 确认其他包不受影响。

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/db/time.ts packages/core/test/time.test.ts \
  packages/core/src/db/schema.ts packages/core/src/db/schema-judging.ts \
  packages/core/src/db/schema-query-sets.ts packages/core/src/db/database.ts \
  packages/core/src/demo/seed-base.ts packages/core/src/routes/query-sets.ts
git commit -m "refactor(core): add second-precision dbNow and a dialect-neutral batch alias"
```

---

### Task 2: 方言 SQL 收拢、时间参数与唯一约束分类

**Files:**
- Modify: `packages/core/src/db/dialect.ts`
- Modify: `packages/core/src/judging/reuse.ts`
- Modify: `packages/core/src/routes/invalidations.ts`
- Modify: `packages/core/src/routes/exam.ts`
- Modify: `packages/core/src/routes/tokens.ts`、`tasks.ts`、`judgments.ts`、`members.ts`、`auth.ts`、`arbitration.ts`
- Modify: `packages/core/scripts/check-boundary.mjs`、`packages/core/scripts/check-boundary.test.mjs`
- Test: `packages/core/test/unique-violation.test.ts` (create)

**Interfaces:**
- Produces：
  ```ts
  export type UniqueTarget =
    | "setup_state.id" | "users.email" | "assignments.pair_user"
    | "judgments.assignment" | "arbitrations.pair";
  export function isUniqueViolation(err: unknown, target: UniqueTarget): boolean;
  export function claimAssignmentSlot(db, assignmentId, pairId, userId, at: Date): Promise<number>;
  export function claimAssignmentSubmission(db, assignmentId, userId, at: Date): Promise<boolean>;
  export function insertApiTokenWithinLimit(db, args: { id; tenantId; userId; name; tokenHash; prefix; createdAt: Date }): Promise<number>;
  export function insertLlmVoteIfEligible(db, args: { ...; createdAt: Date }): Promise<void>;
  export function buildInsertReuseJudgment(tx: DrizzleDb, args: { id; pairId; grade; reason; at: Date }): DatabaseBatch;
  export function buildInsertInvalidatedJudgment(tx: DrizzleDb, args: { id; pairId; reason; at: Date }): DatabaseBatch;
  ```
- Consumes: Task 1 的 `DatabaseBatch`、`dbNow()`。

- [ ] **Step 1: 写失败测试**

`packages/core/test/unique-violation.test.ts`：

```ts
import { describe, expect, it } from "vitest";
import { isUniqueViolation } from "../src/db/dialect";

const wrapped = (message: string, cause?: Error) =>
  new Error(message, cause === undefined ? undefined : { cause });

describe("isUniqueViolation", () => {
  it("classifies each SQLite target", () => {
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: users.email"), "users.email")).toBe(true);
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: setup_state.id"), "setup_state.id")).toBe(true);
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: assignments.pair_id, assignments.user_id"), "assignments.pair_user")).toBe(true);
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: judgments.assignment_id"), "judgments.assignment")).toBe(true);
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: arbitrations.pair_id"), "arbitrations.pair")).toBe(true);
  });

  it("walks the cause chain", () => {
    expect(isUniqueViolation(wrapped("Failed query: insert", new Error("UNIQUE constraint failed: users.email")), "users.email")).toBe(true);
  });

  it("does not mislabel another target", () => {
    expect(isUniqueViolation(wrapped("UNIQUE constraint failed: users.email"), "arbitrations.pair")).toBe(false);
  });
});
```

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/core test -- unique-violation`
Expected: FAIL — `isUniqueViolation` 未导出。

- [ ] **Step 3: 实现方言改动**

`db/dialect.ts`：

- 4 个辅助函数增加 `at: Date` 参数，SQL 里 `${unixepoch()}` 改为 `${at}`；SQLite 的 timestamp 列模式会把 `Date` 映射为秒。`insertApiTokenWithinLimit` 的 `createdAtSeconds` 改为 `createdAt: Date`。
- 新增两个语句构造器（返回类型 `DatabaseBatch`），内容从 `reuse.ts`/`invalidations.ts` 原样搬入，`crypto.randomUUID()` 改由调用方传入 `id`，`unixepoch()` 改为 `${at}`：
  - `buildInsertReuseJudgment`：`INSERT INTO judgments … SELECT … FROM pairs WHERE id=… AND status='pending' AND skip_reuse_detection=0`。
  - `buildInsertInvalidatedJudgment`：同样的形状，grade 取 `prev_grade`，条件 `status='invalidated' AND prev_grade IS NOT NULL`。
- 新增分类器：

```ts
export function isUniqueViolation(err: unknown, target: UniqueTarget): boolean {
  const messages: string[] = [];
  let current: unknown = err;
  while (current instanceof Error) {
    messages.push(current.message);
    current = current.cause;
  }
  const text = messages.join("\n");
  if (!text.includes("UNIQUE constraint failed")) return false;
  switch (target) {
    case "setup_state.id": return text.includes("setup_state.id");
    case "users.email": return text.includes("users.email");
    case "assignments.pair_user":
      return text.includes("assignments.pair_id") && text.includes("assignments.user_id");
    case "judgments.assignment": return text.includes("judgments.assignment_id");
    case "arbitrations.pair": return text.includes("arbitrations.pair_id");
    default: return false;
  }
}
```

调用点更新：

- `tokens.ts:56`：传 `createdAt`（已有 `Date`），删除 `createdAtSeconds` 计算。
- `tasks.ts:336`、`judgments.ts:144/321/482`、`exam.ts:349`：补最后一个参数 `dbNow()`。
- `annotate-consumer.ts:318`：补 `createdAt: dbNow()`。
- `reuse.ts`：用 `buildInsertReuseJudgment(tx, { id: crypto.randomUUID(), pairId: r.pairId, grade: r.grade, reason, at: dbNow() })` 替换 `tx.insert(...).select(...)`；删除不再使用的 `sql` import。
- `invalidations.ts`：同 `buildInsertInvalidatedJudgment`。
- `exam.ts:162`：`sql\`RANDOM()\`` → `sql\`random()\``。
- 5 处错误嗅探改为：
  - `auth.ts`：`isUniqueViolation(err, "setup_state.id")` → `bootstrap_conflict`；`isUniqueViolation(err, "users.email")` → `email_taken`。
  - `members.ts`：`isUniqueViolation(err, "users.email")`。
  - `tasks.ts` 的 `isAssignmentConflict` 改调 `isUniqueViolation(err, "assignments.pair_user")`。
  - `judgments.ts` 的 `isResampleJudgmentConflict` 改调 `isUniqueViolation(err, "judgments.assignment")`。
  - `arbitration.ts` 的 `isActiveArbitrationConflict` 改调 `isUniqueViolation(err, "arbitrations.pair")`。

- [ ] **Step 4: 更新边界门禁**

`check-boundary.mjs`：`UNIXEPOCH_EXEMPT` 只保留 `src/db/dialect.ts`；注释改为“P5 后方言 SQL 只在方言边界”。`check-boundary.test.mjs` 增加一条 fixture：`src/routes/x.ts` 含 `unixepoch()` 时退出 1。

Run:
```bash
pnpm --filter @queryjudge/core test
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
pnpm -r --workspace-concurrency=1 test
```
Expected: 全绿；边界 8/8 + 新 fixture。

- [ ] **Step 5: 提交**

```bash
git add packages/core/src/db/dialect.ts packages/core/src/judging/reuse.ts \
  packages/core/src/routes/invalidations.ts packages/core/src/routes/exam.ts \
  packages/core/src/routes/tokens.ts packages/core/src/routes/tasks.ts \
  packages/core/src/routes/judgments.ts packages/core/src/routes/members.ts \
  packages/core/src/routes/auth.ts packages/core/src/routes/arbitration.ts \
  packages/core/src/llm/annotate-consumer.ts packages/core/scripts/check-boundary.mjs \
  packages/core/scripts/check-boundary.test.mjs packages/core/test/unique-violation.test.ts
git commit -m "refactor(core): centralize dialect SQL and classify unique violations"
```

---

### Task 3: PG schema、迁移与漂移测试

**Files:**
- Create: `packages/core/dialect/pg/db/schema.ts`、`schema-judging.ts`、`schema-query-sets.ts`
- Create: `packages/core/drizzle.pg.config.ts`
- Create: `packages/core/drizzle-pg/`（`drizzle-kit generate` 产物）
- Create: `scripts/build-pg.mjs`（本 task 只实现 `--assemble-only`）
- Create: `packages/server/vitest.pg.config.ts`
- Create: `packages/server/test/pg/schema-drift.test.ts`
- Modify: `.gitignore`、`packages/server/package.json`（`pg`、`@types/better-sqlite3`、`test:pg`）、`packages/core/package.json`（devDeps `@types/pg`）
- Test: `packages/server/test/pg/schema-drift.test.ts`

**Interfaces:**
- Produces: PG schema 导出与 SQLite 同名的 28 张表；`packages/core/drizzle-pg/0000_init.sql`；`pnpm --filter @queryjudge/server test:pg` 在缺少 `PG_TEST_URL` 时以非零退出。
- Consumes: Task 1 的 `dbNow()`（overlay 里 `import { dbNow } from "./time"`，组装后同目录）。

- [ ] **Step 1: 写组装脚本（只复制）**

`scripts/build-pg.mjs`：

```js
import { cpSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(repo, ".build/core-pg");
const assembleOnly = process.argv.includes("--assemble-only");

rmSync(out, { recursive: true, force: true });
cpSync(join(repo, "packages/core/src"), join(out, "src"), { recursive: true });
cpSync(join(repo, "packages/core/dialect/pg/db"), join(out, "src/db"), { recursive: true });

if (!assembleOnly) {
  throw new Error("build steps land in Task 4");
}
console.log(`assembled ${out}`);
```

`.gitignore` 加一行 `.build/`。

- [ ] **Step 2: collation/type 探针**

先只写 `dialect/pg/db/schema.ts`，包含 `setupState` 一张表：

```ts
import { customType, pgTable, timestamp } from "drizzle-orm/pg-core";
import { dbNow } from "./time";

const cText = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });
const ts = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 0, mode: "date" })
    .notNull()
    .defaultNow()
    .$defaultFn(dbNow);
const tsNullable = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 0, mode: "date" });

export const setupState = pgTable("setup_state", {
  id: cText("id").primaryKey(),
  createdAt: ts("created_at"),
});
```

`drizzle.pg.config.ts`：

```ts
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./.build/core-pg/src/db/schema.ts",
  out: "./drizzle-pg",
});
```

Run:
```bash
node scripts/build-pg.mjs --assemble-only
pnpm --filter @queryjudge/core exec drizzle-kit generate --config drizzle.pg.config.ts
sed -n '1,40p' packages/core/drizzle-pg/0000_init.sql
```
Expected: SQL 含 `"id" "text COLLATE "C""`（或等价合法写法）与 `timestamp with time zone(0) DEFAULT now()`。

**若 `customType` 被 drizzle-kit 错误加引号导致 SQL 非法：停止，报告实际输出，按 controller 裁决回退（不得静默去掉 collation）。**

- [ ] **Step 3: 写完整 PG schema**

删除探针产物（`packages/core/drizzle-pg/` 整个目录），按 SQLite 三个 schema 文件逐表移植（共 28 张表）：

- `text` → `cText`（所有文本列，含 JSON-in-text、主键、外键）。
- `integer` → `integer`；`real` → `doublePrecision`。
- `integer(..., { mode: "timestamp" })` → `ts(name)`（非空）或 `tsNullable(name)`（可空）。
- 保留 `.notNull()`、`.default("pending")`、`.default(0)`、`.default(1)`、`.default("{}")` 等显式默认值；时间戳在 `.defaultNow()` 之外保留 `.$defaultFn(dbNow)`。
- `uniqueIndex` / `index` / 外键名称与列序照抄。`memberships` 的表达式唯一的用 `uniqueIndex("memberships_user_id_role_project_id_unique").on(t.userId, t.role, sql`COALESCE(${t.projectId}, '')`)`（从 `drizzle-orm` 导入 `sql`）。
- 不得新增 SQLite-only 类型或函数。

- [ ] **Step 4: 生成 PG 迁移**

Run:
```bash
node scripts/build-pg.mjs --assemble-only
pnpm --filter @queryjudge/core exec drizzle-kit generate --config drizzle.pg.config.ts
ls packages/core/drizzle-pg
grep -c "CREATE TABLE" packages/core/drizzle-pg/0000_init.sql
```
Expected: `0000_init.sql` 包含 28 张表；`meta/_journal.json` 存在。

- [ ] **Step 5: 写漂移测试**

`packages/server/vitest.pg.config.ts`：

```ts
import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

const CORE_PG = resolve(import.meta.dirname, "../../.build/core-pg/src");

export default defineConfig({
  plugins: [{
    name: "core-pg-alias",
    enforce: "pre",
    resolveId(source) {
      if (source === "@queryjudge/core") return `${CORE_PG}/index.ts`;
      if (source.startsWith("@queryjudge/core/")) {
        return `${CORE_PG}/${source.slice("@queryjudge/core/".length)}.ts`;
      }
      return null;
    },
  }],
  test: { environment: "node", pool: "forks", testTimeout: 30_000, hookTimeout: 60_000 },
});
```

`packages/server/package.json` 的 scripts：

```json
"test:pg": "node -e \"if (!process.env.PG_TEST_URL) { console.error('PG_TEST_URL is required for PG tests'); process.exit(1); }\" && pnpm --filter @queryjudge/core exec node ../../scripts/build-pg.mjs --assemble-only && vitest run --config vitest.pg.config.ts"
```

依赖：`packages/server` 的 `dependencies` 加 `"pg": "^8.16.0"`，`devDependencies` 加 `"@types/pg": "^8.15.0"` 与 `"@types/better-sqlite3": "^9.6.0"`（漂移测试直接开 SQLite 库）；`packages/core` 的 `devDependencies` 加 `"@types/pg": "^8.15.0"`（PG 覆盖层类型检查）。

`test/pg/schema-drift.test.ts` 的核心断言：

```ts
import Database from "better-sqlite3";
import { drizzle as sqliteDrizzle } from "drizzle-orm/better-sqlite3";
import { migrate as sqliteMigrate } from "drizzle-orm/better-sqlite3/migrator";
import { Client, Pool } from "pg";
import { drizzle as pgDrizzle } from "drizzle-orm/node-postgres";
import { migrate as pgMigrate } from "drizzle-orm/node-postgres/migrator";
import * as pgSchema from "@queryjudge/core/db/schema";

const ROOT = resolve(__dirname, "../../..");
const PG_URL = process.env.PG_TEST_URL!;
const schema = `drift_${randomUUID().replaceAll("-", "")}`;

// beforeAll: CREATE SCHEMA; Pool({ connectionString, options: `-c search_path=${schema}` });
//            pgMigrate(db, { migrationsFolder: join(ROOT, "packages/core/drizzle-pg"), migrationsSchema: schema });
//            SQLite: new Database(":memory:"); sqliteMigrate(... packages/core/drizzle);
// afterAll:  DROP SCHEMA ... CASCADE; pool.end(); admin.end(); sqlite.close();
// 断言：
// - 表集合（排除 sessions / drizzle / sqlite_ 内部表）相等；
// - 每张表的列名、notNull、主键列序相等；
// - 唯一约束按列集合比较：显式命名的 uniqueIndex 保留名称 + 列序，
//   列级 .unique() 与主键只比列序（SQLite 自动索引名与 PG 不同）；
// - 外键按 (from, refTable, refColumn) 集合比较（不比较自动生成的约束名）；
// - 默认值规范化后相等：去 `::type` 与多余括号，`now()` ↔ `unixepoch()` 记为 "<ts>"，
//   `'pending'` ↔ `'pending'`，`0` ↔ `0`；
// - 类型映射：pg `text`→sqlite `TEXT`，`integer`→`INTEGER`，`double precision`→`REAL`，
//   `timestamp with time zone`→sqlite `INTEGER`。
```

- [ ] **Step 6: 确认 GREEN（需要 PG）**

Run:
```bash
PG_TEST_URL=postgres://postgres:postgres@localhost:5432/queryjudge_test \
  pnpm --filter @queryjudge/server test:pg -- test/pg/schema-drift.test.ts
```
Expected: 漂移测试通过；若失败，按输出修正 PG schema 或迁移，不得放宽比较。

- [ ] **Step 7: 提交**

```bash
git add scripts/build-pg.mjs .gitignore packages/core/dialect/pg/db \
  packages/core/drizzle.pg.config.ts packages/core/drizzle-pg \
  packages/server/vitest.pg.config.ts packages/server/test/pg/schema-drift.test.ts \
  packages/server/package.json pnpm-lock.yaml
git commit -m "feat(core): add the postgres schema, migrations, and drift gate"
```

---

### Task 4: PG 端口类型、方言 SQL 与构建/类型检查

**Files:**
- Create: `packages/core/dialect/pg/db/database.ts`
- Create: `packages/core/dialect/pg/db/dialect.ts`
- Create: `packages/core/tsconfig.pg.json`
- Create: `packages/server/tsconfig.pg.json`
- Modify: `scripts/build-pg.mjs`（补 tsc）
- Test: 无新测试；以 `tsc` 与 Task 3/5/7 的运行覆盖

**Interfaces:**
- Produces: PG 版 `Database`/`DatabaseBatch`/`DrizzleDb`；PG 版 `dialect.ts` 导出与 SQLite 完全同名同签名的符号（含 Task 2 新增的 `isUniqueViolation`、两个语句构造器）。
- Consumes: Task 2 的接口、Task 3 的 schema。

- [ ] **Step 1: 写 PG `database.ts`**

```ts
import type { BatchItem } from "drizzle-orm/batch";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { SQLWrapper } from "drizzle-orm";
import type * as schema from "./schema";

export type DrizzleDb = NodePgDatabase<typeof schema>;
export type DatabaseBatch = BatchItem<"pg">;
export type QueryDb = Omit<DrizzleDb, "execute">;

export interface UnitOfWorkResult { changes: number; }

export interface DatabaseOperations {
  unitOfWork(build: (tx: DrizzleDb) => readonly DatabaseBatch[]): Promise<UnitOfWorkResult[]>;
  runSql(query: SQLWrapper): Promise<{ changes: number }>;
  allSql<T = unknown>(query: SQLWrapper): Promise<T[]>;
}

export type Database = QueryDb & DatabaseOperations;

export function attachDatabaseOps(db: DrizzleDb, ops: DatabaseOperations): Database {
  return Object.assign(db, ops) as Database;
}
```

（SQLite 版同样导出 `DatabaseBatch`，由 Task 1 完成。）

- [ ] **Step 2: 写 PG `dialect.ts`**

逐函数移植 Task 2 后的 SQLite 版，改动仅限：

- `unixepoch()` → `${at}`（`Date` 直接绑定到 `timestamptz`）。
- `insertApiTokenWithinLimit` 用 `args.createdAt`。
- `insertCascadeJobIfEligible` 保留 `ON CONFLICT DO NOTHING`（PG 支持）；依赖 Task 3 的列默认值。
- 两个语句构造器用 `${at}` 和时间戳列。
- `isUniqueViolation` 的 PG 实现：

```ts
function unwrap(err: unknown): Array<Error & { code?: string; constraint?: string }> {
  const out: Array<Error & { code?: string; constraint?: string }> = [];
  let current: unknown = err;
  while (current instanceof Error) {
    out.push(current as Error & { code?: string; constraint?: string });
    current = current.cause;
  }
  return out;
}

const PG_CONSTRAINT: Record<UniqueTarget, string> = {
  "setup_state.id": "setup_state_pkey",
  "users.email": "users_email_unique",
  "assignments.pair_user": "assignments_pair_id_user_id_unique",
  "judgments.assignment": "judgments_assignment_id_resample_unique",
  "arbitrations.pair": "arbitrations_pair_id_active_unique",
};

export function isUniqueViolation(err: unknown, target: UniqueTarget): boolean {
  const name = PG_CONSTRAINT[target];
  return unwrap(err).some(
    (e) =>
      e.code === "23505" &&
      (e.constraint === name || (e as { detail?: string }).detail?.includes(name) === true),
  );
}
```

（Postgres 对 partial unique index 可能把索引名放在 `detail` 而不是 `constraint`，两者都认。）

- `claimAssignmentSubmission` 的 UPDATE 加 `RETURNING id` 或用 `changes > 0`；`runSql` 返回 `rowCount`，保持 `changes > 0` 语义。
- 所有 `runSql` 的 `changes` 来自 adapter 的 `rowCount`。

- [ ] **Step 3: 补构建脚本与 tsconfig**

`scripts/build-pg.mjs` 在 assemble 之后：

```js
execSync("pnpm --filter @queryjudge/core exec tsc -p tsconfig.pg.json", { stdio: "inherit", cwd: repo });
execSync("pnpm --filter @queryjudge/server exec tsc -p tsconfig.pg.json", { stdio: "inherit", cwd: repo });
```

`packages/core/tsconfig.pg.json`：

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "noEmit": true },
  "include": ["../../.build/core-pg/src/**/*.ts"]
}
```

`packages/server/tsconfig.pg.json`：

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "noEmit": true,
    "baseUrl": ".",
    "paths": {
      "@queryjudge/core": ["../../.build/core-pg/src/index.ts"],
      "@queryjudge/core/*": ["../../.build/core-pg/src/*"]
    }
  },
  "include": ["src/**/*.ts", "test/pg/**/*.ts"]
}
```

- [ ] **Step 4: 确认 GREEN**

Run:
```bash
node scripts/build-pg.mjs
pnpm -r --workspace-concurrency=1 test
```
Expected: 组装后 core PG 与 server PG 的 `tsc` 都干净；SQLite 全量测试仍绿。

- [ ] **Step 5: 提交**

```bash
git add packages/core/dialect/pg/db/database.ts packages/core/dialect/pg/db/dialect.ts \
  packages/core/tsconfig.pg.json packages/server/tsconfig.pg.json scripts/build-pg.mjs
git commit -m "feat(core): add the postgres port types and dialect SQL"
```

---

### Task 5: PG 适配器、会话存储与并发测试

**Files:**
- Create: `packages/server/src/db/postgres.ts`
- Test: `packages/server/test/pg/db.test.ts`

**Interfaces:**
- Produces：
  ```ts
  export interface PgDatabase { pool: Pool; db: Database; }
  export function openPgDatabase(url: string, opts: { poolSize: number }): PgDatabase;
  export function migratePgDatabase(pool: Pool, dir: string, opts?: { migrationsSchema?: string }): Promise<void>;
  export function ensurePgSessionSchema(pool: Pool): Promise<void>;
  export function createPgSessionStore(pool: Pool, opts?: { now?: () => number }): SessionStore;
  export function isRetryablePgError(err: unknown): boolean;
  ```
- Consumes: Task 4 的 PG `Database`/`DatabaseBatch`。

- [ ] **Step 1: 写失败测试**

`packages/server/test/pg/db.test.ts` 至少断言：

```ts
it("commits a unit of work and reports per-statement changes", async () => {
  const { db } = openPgDatabase(PG_URL, { poolSize: 2 });
  const [a, b] = await db.unitOfWork((tx) => [
    tx.insert(tenants).values({ id: "t1", name: "Tenant" }),
    tx.insert(users).values({ id: "u1", tenantId: "t1", email: "a@b.c", name: "A", passwordHash: "x" }),
  ]);
  expect(a.changes).toBe(1);
  expect(b.changes).toBe(1);
});

it("rolls the whole unit of work back", async () => {
  await expect(db.unitOfWork((tx) => [
    tx.insert(tenants).values({ id: "t2", name: "Two" }),
    tx.insert(tenants).values({ id: "t2", name: "Duplicate" }),
  ])).rejects.toBeTruthy();
  expect(await db.allSql(sql`SELECT id FROM tenants WHERE id = 't2'`)).toEqual([]);
});

it("caps concurrent assignment claims at human_votes_required and keeps seq unique", async () => {
  // 建 round/query/product/pair（humanVotesRequired=2），并发调用 claimAssignmentSlot 5 次
  // 断言成功数为 2，且 assignments.seq 为 {1,2}
});

it("keeps a single tenant admin", async () => {
  // 两个 admin 并发 disableMemberWithAdminGuard，断言最多一个 changes=1
});

it("inserts an LLM vote once for duplicate deliveries", async () => {
  // 同一 job 并发/顺序两次 insertLlmVoteIfEligible，断言 judgments 只有 1 条
});

it("stores sessions with TTL", async () => { /* put/get/expire/delete */ });
```

每个套件在 `beforeAll` 建独立 schema（`CREATE SCHEMA` + `Pool({ options: "-c search_path=..." })`）并调用 `migratePgDatabase(pool, join(ROOT, "packages/core/drizzle-pg"), { migrationsSchema: schema })`；`afterAll` 删 schema 并 `pool.end()`。建 pair 的最小数据参考 `packages/core/test/tasks.test.ts` 的 fixture 构造。

并发用例直接导入 `@queryjudge/core/db/dialect`（vitest alias 指向 PG overlay）。

- [ ] **Step 2: 确认 RED**

Run:
```bash
PG_TEST_URL=... pnpm --filter @queryjudge/server test:pg -- test/pg/db.test.ts
```
Expected: FAIL — `../src/db/postgres` 不存在。

- [ ] **Step 3: 实现**

`postgres.ts`：

- `openPgDatabase`：`new Pool({ connectionString: url, max: poolSize })`；`drizzle(pool, { schema })`；`attachDatabaseOps(db, { unitOfWork, runSql, allSql })`。
- `unitOfWork`：`withSerializableRetry(() => db.transaction(async (tx) => { const out = []; for (const stmt of build(tx)) { const res = await stmt; out.push({ changes: res.rowCount ?? 0 }); } return out; }, { isolationLevel: "serializable" }))`。重试重新调用 `build`，每次用新的 `tx`。
- `runSql`：`withSerializableRetry(() => db.transaction((tx) => tx.execute(query), { isolationLevel: "serializable" }))`，返回 `rowCount`。
- `allSql`：`(await db.execute(query)).rows`，不做重试。
- `withSerializableRetry`：默认最多 6 次尝试（5 次重试；25 路并发实测 4 次不足），遇 `isRetryablePgError`（walk cause，`code === "40001" || code === "40P01"`）重试，否则抛。
- `migratePgDatabase(pool, dir, opts)`：`pool.connect()` → `SELECT pg_advisory_lock($1)` → `migrate(drizzle(client, { schema }), { migrationsFolder: dir, migrationsSchema: opts?.migrationsSchema })` → unlock → release；失败也 unlock/release。
- PG sessions DDL：
  ```sql
  CREATE TABLE IF NOT EXISTS sessions (
    token text PRIMARY KEY, data text NOT NULL,
    expires_at bigint NOT NULL, updated_at bigint NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
  ```
  Store 用 `INSERT … ON CONFLICT (token) DO UPDATE`、`DELETE`，毫秒 TTL 语义与 SQLite 版一致。

- [ ] **Step 4: 确认 GREEN**

Run:
```bash
PG_TEST_URL=... pnpm --filter @queryjudge/server test:pg -- test/pg/db.test.ts
```
Expected: 全部通过，包括并发用例。

- [ ] **Step 5: 提交**

```bash
git add packages/server/src/db/postgres.ts packages/server/test/pg/db.test.ts
git commit -m "feat(server): add the postgres adapter with serializable retries"
```

---

### Task 6: 配置、启动器注入与镜像双入口

**Files:**
- Modify: `packages/server/src/config.ts`
- Modify: `packages/server/src/runtime/bootstrap.ts`
- Modify: `packages/server/src/runtime/services.ts`
- Create: `packages/server/src/runtime/open-pg.ts`
- Create: `packages/server/src/index-pg.ts`
- Modify: `packages/server/src/index.ts`
- Modify: `packages/server/package.json`（`build:pg`）
- Create: `scripts/docker-entrypoint.sh`
- Modify: `Dockerfile`
- Modify: `packages/server/test/bootstrap.test.ts`、`http.test.ts`、`services.test.ts`（`buildRuntime` 新签名）
- Test: `packages/server/test/config.test.ts`、`packages/server/test/pg/boot.test.ts`（可选，PG job）

**Interfaces:**
- Produces：
  ```ts
  interface ServerConfig { databaseUrl?: string; databasePoolSize: number; pgMigrationsDir: string; /* existing fields */ }
  export type DatabaseOpener = (config: ServerConfig) => Promise<{ db: Database; sessions: SessionStore; close(): Promise<void> }>;
  export async function startServer(config?: ServerConfig, open?: DatabaseOpener): Promise<RunningServer>;
  export function buildRuntime(config: ServerConfig, db: Database, sessions: SessionStore): ServerRuntime;
  export function formatPgUrlForLog(url: string): string; // scheme://host:port/database，丢弃 user/password
  export function openPg(config: ServerConfig): Promise<{ db: Database; sessions: SessionStore; close(): Promise<void> }>;
  ```
- Consumes: Task 5 的 `openPgDatabase`/`migratePgDatabase`/session store。

- [ ] **Step 1: 写失败测试**

`packages/server/test/config.test.ts` 增加：

```ts
it("prefers DATABASE_URL and ignores DATABASE_PATH", () => {
  const cfg = loadConfig({ DATABASE_URL: "postgres://u:p@h:5432/db", DATABASE_PATH: "/data/x.db" });
  expect(cfg.databaseUrl).toBe("postgres://u:p@h:5432/db");
});

it("validates DATABASE_POOL_SIZE", () => {
  expect(() => loadConfig({ DATABASE_POOL_SIZE: "0" })).toThrow(/DATABASE_POOL_SIZE/);
});

it("defaults PG migrations dir", () => {
  expect(loadConfig({}).pgMigrationsDir).toBe("../core/drizzle-pg");
});

it("redacts the database password in logs", () => {
  expect(formatPgUrlForLog("postgres://u:secret@db.internal:5432/qj")).toBe(
    "postgres://db.internal:5432/qj",
  );
});
```

`formatPgUrlForLog` 放在 `config.ts`（或 `db/postgres.ts` 并从两处导出），实现用 `new URL()` 重组，绝不字符串拼接。

- [ ] **Step 2: 确认 RED**

Run: `pnpm --filter @queryjudge/server test -- config`
Expected: FAIL — 新字段不存在。

- [ ] **Step 3: 实现**

- `config.ts`：新增 `databaseUrl`（`optional(env.DATABASE_URL)`）、`pgMigrationsDir`（默认 `../core/drizzle-pg`）、`databasePoolSize`（`positiveInteger`，默认 10）。
- `bootstrap.ts`：
  - 抽出 `openSqlite(config)`（现有 `openDatabase` + `migrateDatabase` + `ensureSessionSchema` + store）。
  - `startServer(config = loadConfig(), open: DatabaseOpener = openSqlite)`；`const { db, sessions, close } = await open(config)`；`buildRuntime(config, db, sessions)`；关闭时 `await close()`。
  - `buildRuntime` 签名改为 `(config, db, sessions)`，`services` 里继续放 `db`/`sessions`；其他逻辑不动。三个现有 server 测试里 `buildRuntime(config, db, raw)` 的调用改为传 `createSessionStore(raw)`；`startServer(tempConfig())` 保持可用（默认 opener 仍是 `openSqlite`）。
- `index-pg.ts`：`startServer(loadConfig(), openPg)`，其中 `openPg` 在 `runtime/open-pg.ts`：用 `openPgDatabase` + `migratePgDatabase` + `ensurePgSessionSchema` + `createPgSessionStore`；启动日志用 `formatPgUrlForLog`，只打印 scheme/host/database。
- `index.ts`：保持 `startServer()`。
- `package.json`：`"build:pg": "node ../../scripts/build-pg.mjs"`；根 `package.json` 同样加 `"build:pg"`。
- `Dockerfile`：build 阶段加 `pnpm --filter @queryjudge/server build:pg`；runtime 阶段加 `ENV PG_MIGRATIONS_DIR=/app/drizzle-pg`，复制 `drizzle-pg` 与 `docker-entrypoint.sh`；`CMD ["./docker-entrypoint.sh"]`。
- `scripts/docker-entrypoint.sh`：

```sh
#!/bin/sh
set -eu
if [ -n "${DATABASE_URL:-}" ]; then
  exec node /app/dist/server-pg.mjs
fi
exec node /app/dist/server.mjs
```

`chmod +x`。`scripts/build-pg.mjs` 末尾补 esbuild 步骤（外部 `pg`/`better-sqlite3`，插件把 `@queryjudge/core` 指到 `.build/core-pg/src`）。

- [ ] **Step 4: 确认 GREEN**

Run:
```bash
pnpm --filter @queryjudge/server test
pnpm --filter @queryjudge/server exec tsc --noEmit
pnpm --filter @queryjudge/server build
node scripts/build-pg.mjs
ls -lh packages/server/dist/server.mjs packages/server/dist/server-pg.mjs
node scripts/docker-entrypoint.sh --help 2>&1 | head -3   # 仅验证脚本语法
pnpm -r --workspace-concurrency=1 test
```
Expected: SQLite server 测试/构建通过；两个 bundle 生成；全量 SQLite 绿。

- [ ] **Step 5: 提交**

```bash
git add packages/server/src/config.ts packages/server/src/runtime/bootstrap.ts \
  packages/server/src/runtime/services.ts packages/server/src/runtime/open-pg.ts \
  packages/server/src/index.ts packages/server/src/index-pg.ts \
  packages/server/package.json package.json scripts/docker-entrypoint.sh Dockerfile \
  packages/server/test/config.test.ts packages/server/test/bootstrap.test.ts \
  packages/server/test/http.test.ts packages/server/test/services.test.ts
git commit -m "feat(server): select sqlite or postgres at runtime"
```

---

### Task 7: PG HTTP 集成测试

**Files:**
- Create: `packages/server/test/pg/api.test.ts`
- Modify: `packages/server/test/pg/` 的 setup helpers（如有）

**Interfaces:**
- Consumes: Task 6 的 `startServer(config, openPg)`（`openPg` 从 `../src/runtime/open-pg` 导入）、Task 5 的 adapter/session store。
- Produces: PG 端到端覆盖（setup/auth/project/query/round/vote/metrics/export/并发/409/排序）。

- [ ] **Step 1: 写测试骨架**

用 `startServer({ ...loadConfig({...}), port: 0 }, openPg)` 启动（`loadConfig` 显式传 `DATABASE_URL`、非空 `MASTER_KEY`/`CREDENTIAL_KEY`、临时 `staticDir`、`demoMode:false`）；每个套件独立 schema；`fetch` 带 cookie。流程尽量照抄 `packages/core/test/bootstrap.test.ts`、`rounds.test.ts`、`metrics-api.test.ts` 的请求体，不重新发明契约。

必含断言：

```ts
it("runs the full human-judging flow and exposes per-query metrics", async () => {
  // setup -> login -> project -> import queries -> round -> exam? -> tasks -> judgments -> finalize
  // GET /v1/rounds/:id/metrics?per_query=1 -> per_query 存在且 NDCG 与 SQLite fixture 同值
});

it("returns 409 for a duplicate email and keeps invites idempotent", async () => { /* 并发两次邀请同一邮箱 */ });

it("enforces the API token cap under concurrency", async () => {
  const results = await Promise.all(Array.from({ length: 25 }, () => createToken()));
  expect(results.filter((r) => r.status === 201)).toHaveLength(20);
});

it("orders Chinese names and query texts like SQLite", async () => {
  // seed 三个中文名/查询，断言 /v1 列表顺序
});

it("selects the same latest snapshot when timestamps tie", async () => {
  // 同一秒内两条 snapshot，断言与 id 决胜规则一致
});
```

- [ ] **Step 2: 确认 RED**

Run:
```bash
PG_TEST_URL=... pnpm --filter @queryjudge/server test:pg -- test/pg/api.test.ts
```
Expected: FAIL（server PG 路径未完成或断言不满足）。

- [ ] **Step 3: 修正实现直到 GREEN**

只允许改 PG 方言/适配器/测试夹具；不得改 `/api` 契约或 SQLite 行为。

- [ ] **Step 4: 确认 GREEN**

Run:
```bash
PG_TEST_URL=... pnpm --filter @queryjudge/server test:pg
```
Expected: `db`、`schema-drift`、`api` 三个文件全绿。

- [ ] **Step 5: 提交**

```bash
git add packages/server/test/pg
git commit -m "test(server): cover the postgres http flow and concurrency"
```

---

### Task 8: CI 的 PG job 与 Docker PG smoke

**Files:**
- Modify: `.github/workflows/ci.yml`
- Test: YAML 解析 + 本地 `pnpm build:pg` + `test:pg`（有 PG 时）

**Interfaces:**
- Consumes: Task 3–7 的脚本与测试。
- Produces: `pg` job 与 `docker` job 的 PG 容器验证。

- [ ] **Step 1: 加 `pg` job**

```yaml
  pg:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env:
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: queryjudge_test
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 5s --health-timeout 5s --health-retries 20
    env:
      PG_TEST_URL: postgres://postgres:postgres@localhost:5432/queryjudge_test
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm build:pg
      - run: pnpm --filter @queryjudge/server test:pg
```

- [ ] **Step 2: docker job 加 PG 容器**

在现有 `docker` job 增加 postgres service，并在 SQLite 容器验证后追加：

```yaml
    services:
      postgres:
        image: postgres:17
        env:
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: queryjudge_test
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 5s --health-timeout 5s --health-retries 20
```

```yaml
      - name: Run the image against postgres
        run: |
          docker run -d --name queryjudge-pg -p 3001:3000 \
            --network host \
            -e DATABASE_URL=postgres://postgres:postgres@localhost:5432/queryjudge_test \
            -e CREDENTIAL_KEY=$(openssl rand -hex 32) queryjudge:ci
          for i in $(seq 1 30); do curl -fsS http://localhost:3001/api/health && break; sleep 1; done
          curl -fsS http://localhost:3001/v1/health
          curl -fsS http://localhost:3001/ | grep -q '<div id="app"></div>'
          docker logs queryjudge-pg || true
          docker rm -f queryjudge-pg || true
```

（`postgres` service 与 `queryjudge-pg` 都监听宿主端口时用 `--network host`；若与现有 SQLite 容器端口冲突，改用独立端口并调整 health URL。）

- [ ] **Step 3: 本地验证配置**

```bash
ruby -ryaml -e "YAML.load_file('.github/workflows/ci.yml'); puts 'yaml ok'"
pnpm build:pg
```
Expected: `yaml ok`；本地构建通过。

- [ ] **Step 4: 提交**

```bash
git add .github/workflows/ci.yml
git commit -m "ci: run the postgres suite and image smoke"
```

---

### Task 9: 文档、CHANGELOG 2.6.0 与终验

**Files:**
- Modify: `README.md`、`CONTRIBUTING.md`、`CHANGELOG.md`
- Modify: `packages/core/dialect/pg/` 顶部注释（如与实现不符）

**Interfaces:**
- Consumes: 前 8 个 task 的全部产物。

- [ ] **Step 1: 写文档**

- `README.md` 新增 “Postgres（可选）”：
  - `DATABASE_URL` 示例、`DATABASE_POOL_SIZE`、`PG_MIGRATIONS_DIR`；
  - 启动命令（同一个镜像，设置 `DATABASE_URL` 即切换）；
  - 说明：PG 从空库开始、无 SQLite→PG 数据迁移；单进程；写路径 `SERIALIZABLE` 重试；
  - 保留 SQLite 为默认，Cloudflare Demo 仍用 D1。
- `CONTRIBUTING.md`：`test:pg` 需要 `PG_TEST_URL`；本地 `brew install postgresql@17` 或 CI；`build:pg` 的作用；`pnpm publish` 不受影响。
- `CHANGELOG.md`：`## [2.6.0] - 2026-12-06`，列出 PG 方言、`DATABASE_URL`、漂移门禁、`SERIALIZABLE` 并发语义、CI pg job。

- [ ] **Step 2: 全量终验**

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
pnpm build:pg
pnpm --filter worker exec wrangler d1 migrations list queryjudge --local
```

再有 PG 时：

```bash
PG_TEST_URL=... pnpm --filter @queryjudge/server test:pg
```

Expected: SQLite 全量绿；类型检查干净；两个边界门禁通过；SQLite 迁移仍是 17 个；PG 三个测试文件全绿。

- [ ] **Step 3: 部署 smoke（SQLite；PG 如有本地实例）**

按 P4 的 `deploy-layout smoke` 方式启动 `dist/server.mjs`，验证 `/api/health`、`/v1/health`、首页；若本机有 PG，再用 `DATABASE_URL` 启动 `dist/server-pg.mjs` 验证同样三点。

- [ ] **Step 4: 提交**

```bash
git add README.md CONTRIBUTING.md CHANGELOG.md
git commit -m "docs: release 2.6.0 with postgres support"
```

---

## Self-Review Notes

- **Spec coverage**：D1（Demo 留 D1）→ 全局约束与「不动」清单；D2（双 schema + 漂移）→ Task 3；D3（类型映射）→ Task 3；D4（覆盖层双构建）→ Task 3/4/6；并发（§4.7）→ Task 5/7；唯一约束 → Task 2/7；默认值/精度 → Task 1/3/5/7；迁移隔离 → Task 3/5；CI/镜像 → Task 6/8；文档 → Task 9。
- **环境**：PG 任务需要 `PG_TEST_URL`；本机没有 Postgres/Docker，执行方式需在开工前确定（本地安装或 CI）。
- **不做**：全量 892 个 core 测试跑 PG（spec §6.4）；SQLite→PG 数据迁移；Cloudflare/D1 改动。
