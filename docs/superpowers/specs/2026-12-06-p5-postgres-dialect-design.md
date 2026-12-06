# P5 Postgres 方言设计

日期：2026-12-06
状态：待 builder 审查后定稿
前置：P1–P4 已完成（`v2.5.0`）；Cloudflare Demo、D1 适配器与现有 SQLite 路径保持不变。

## 1. 意图与背景

QueryJudge 的默认自部署形态是单容器 + 内嵌 SQLite。目标用户（公司搜索负责人及其团队）中有一类需要把数据库放在已有的 Postgres 基础设施上：更大的查询集 / pair 量、集中备份与权限、与内部 BI/数据平台共用实例。

P1 已经把原生 SQL 收拢到 `core/src/db/dialect.ts`、把批量写收拢到 `Database.unitOfWork`，为第二种方言留出了接口。P5 兑现这条路径：**同一套 core 源码、同一套 HTTP 契约，可以跑在 SQLite 或 Postgres 上；SQLite 仍是默认，Postgres 是显式选择。**

Cloudflare 官方 Demo 继续使用 D1，本期不改 wrangler、不改 D1 适配器、不改 Demo 行为。

## 2. 目标 / 非目标 / 反目标

### 目标

- `DATABASE_URL` 存在时，Node server 连接 Postgres 并自动迁移；不存在时行为与今天完全一致（SQLite 文件）。
- 同一个 Docker 镜像同时支持两种数据库，不需要两个 tag。
- 核心业务代码（路由、领域逻辑、消费者）不为方言写分支；方言差异只出现在 `db/` 覆盖层与 server 适配器。
- `/api` 与 `/v1` 的路径、响应形状、错误码、队列消息体、cron、demo 行为不变。
- PG 有独立的 Drizzle schema、迁移目录和漂移门禁；两套 schema 的结构差异会被测试拦住。
- PG 路径有真实集成测试：迁移、并发原子性、代表性 HTTP 全链路。

### 非目标

- SQLite → Postgres 的数据迁移工具。PG 从空库开始，通过 API/导入建立数据。
- Cloudflare Demo 迁到 Postgres、Hyperdrive、D1 退役。
- 多进程 / 分布式部署、连接池外的读写分离、PG 复制/高可用。
- 把现有 892 个 core 测试全量跑在 PG 上（见 §6.4：用 PG 专属集成套件替代）。
- 新增产品功能、改前端。

### 反目标

- 核心路由出现 `if (dialect === "pg")` 或对 `Database` 的类型断言分支。
- 两套 schema 靠人工同步、没有漂移门禁。
- PG 支持导致 SQLite 默认路径变慢、变复杂或需要额外配置。
- 镜像因为 PG 变成两个发布物或要求用户换镜像。

## 3. 已确认的决策

| # | 决策 | 理由 | 代价 |
|---|---|---|---|
| D1 | Cloudflare Demo 继续用 D1 | Demo 零风险，本期不动 CF | 长期维护 D1 / better-sqlite3 / pg 三个驱动、两套 schema |
| D2 | 手写 `schema-pg` + PG 迁移 + 漂移测试 | 28 张表是一次性成本，贴合 Drizzle 模型，无自研 codegen | 以后改 schema 要改两处（漂移测试拦住漏改） |
| D3 | 类型映射用 T3：JSON 保持 `text`，0/1 标志保持 `integer`，时间戳用 `timestamptz` | 应用层两种方言都拿到 `Date`，JSON 解析和标志比较代码不变 | 裸 SQL 的时间参数必须进方言层 |
| D4 | 方言覆盖层 + 双构建（A1） | 一份 core 源、完整类型检查、不改 88 个 import | 构建多一步、镜像多一个 bundle |

## 4. 架构

### 4.1 方言覆盖层

```
packages/core/
  src/                      # 唯一逻辑源（SQLite 类型）
  dialect/pg/db/
    schema.ts               # 覆盖 src/db/schema.ts
    schema-judging.ts       # 覆盖 src/db/schema-judging.ts
    schema-query-sets.ts    # 覆盖 src/db/schema-query-sets.ts
    database.ts             # 覆盖 src/db/database.ts（node-postgres 端口类型）
    dialect.ts              # 覆盖 src/db/dialect.ts（PG 原生 SQL）
  drizzle/                  # 现有 SQLite 迁移（不动）
  drizzle-pg/               # 新增 PG 迁移
```

覆盖层是**完整替换**这 5 个文件，不是补丁。它们导出与 SQLite 版相同的符号名，因此 core 源码不需要任何 import 改动。

唯一的两处 core 类型调整：`database.ts` 增加方言中立的批量别名

```ts
// SQLite 版
export type DatabaseBatch = BatchItem<"sqlite">;
// PG 覆盖版
export type DatabaseBatch = BatchItem<"pg">;
```

`demo/seed-base.ts:56` 与 `routes/query-sets.ts:446` 把写死的 `BatchItem<"sqlite">` 改为 `DatabaseBatch`。除此之外业务代码不动。

构建脚本 `scripts/build-pg.mjs`：

1. 复制 `packages/core/src` → `.build/core-pg/src`（`.build/` 进 `.gitignore`）。
2. 用 `dialect/pg/db/*` 覆盖对应文件。
3. `tsc -p packages/core/tsconfig.pg.json --noEmit` 对整套覆盖后的 core 做完整类型检查。
4. `tsc -p packages/server/tsconfig.pg.json --noEmit` 检查 server 的 PG 适配器与入口（`paths` 把 `@queryjudge/core` 指向 `.build/core-pg/src`）。
5. esbuild 打包 `packages/server/src/index-pg.ts` → `packages/server/dist/server-pg.mjs`，用 alias 把 `@queryjudge/core` / `@queryjudge/core/*` 指向 `.build/core-pg/src/*`；`pg` 与 `better-sqlite3` 保持 external。

SQLite 构建不变：`server build` 继续用 `src` 与 `dist/server.mjs`。CI 两种构建都跑。

### 4.2 数据库端口（PG 版 `database.ts`）

```ts
export type DrizzleDb = NodePgDatabase<typeof schema>;
export type DatabaseBatch = BatchItem<"pg">;
export type QueryDb = Omit<DrizzleDb, "execute">;
export interface DatabaseOperations {
  unitOfWork(build: (tx: DrizzleDb) => readonly DatabaseBatch[]): Promise<UnitOfWorkResult[]>;
  runSql(query: SQLWrapper): Promise<{ changes: number }>;
  allSql<T = unknown>(query: SQLWrapper): Promise<T[]>;
}
export type Database = QueryDb & DatabaseOperations;
```

语义与 SQLite 版逐条对齐：

- `unitOfWork` 在一个真实事务里按顺序执行 `build(tx)` 返回的语句，每条返回 `rowCount`；任一失败回滚全部。事务隔离级别为 `SERIALIZABLE`，遇到序列化失败/死锁（SQLSTATE `40001`/`40P01`）时整段重试，默认最多 6 次尝试（见 §4.7；实测 25 路并发下 4 次不够）。
- `runSql` 同样在 `SERIALIZABLE` 单语句事务中执行并返回受影响行数，并参与同一套重试；只读的 `allSql` 返回行数组，保持默认隔离级别且不重试。
- 端口不暴露 `pool`/`client`；连接生命周期由 server 适配器持有。

### 4.3 原生 SQL 与函数收拢

P5 起，`db/dialect.ts` 是唯一允许出现方言相关 SQL 的模块。规则细化为：

- **方言相关**（时间函数、upsert 语法、条件插入）：必须进 `dialect.ts`。
- **可移植片段**（参数绑定、`random()`、`col + 1`）：允许在 core 内联，但时间值不得内联存储格式。

需要处理的现有代码：

| 位置 | 现状 | 处理 |
|---|---|---|
| `dialect.ts` 4 个原子辅助 | `unixepoch()` | 增加 `at: Date` 参数；SQLite 版绑定秒，PG 版绑定 `Date` |
| `judging/reuse.ts:139` | `tx.insert(...).select(sql\`... unixepoch()\`)` | 改为 `dialect.buildInsertReuseJudgment(tx, args)`，返回 `BatchItem`，保持 `unitOfWork` 原子性 |
| `routes/invalidations.ts:311` | 同上 | 同上，`dialect.buildInsertInvalidatedJudgment(tx, args)` |
| `routes/exam.ts:162` | `sql\`RANDOM()\`` | 改成可移植的 `sql\`random()\``（SQLite 与 PG 都支持） |
| `routes/exam.ts:373` | `sql\`${useCount} + 1\`` | 可移植，保留 |

方言模块可以在 `unitOfWork` 内导出**语句构造器**（接收 `tx` 并返回 `BatchItem`），这样原子性不会被拆散。

### 4.4 类型映射（T3）

| SQLite (`sqlite-core`) | Postgres (`pg-core`) | 说明 |
|---|---|---|
| `text` | `text COLLATE "C"` | 用 `customType` 包装为 `cText`；匹配 SQLite 的 BINARY 排序（中文名单不受 PG locale 影响） |
| `text` 存 JSON | `text` | 应用层继续 `JSON.parse`，不换 `jsonb` |
| `integer` | `integer` | 0/1 标志保持整数，`eq(flag, 1)` 不变 |
| `real` | `double precision` | SQLite `REAL` 是 8 字节，PG `real` 只有 4 字节 |
| `integer(..., { mode: "timestamp" })` | `timestamptz(..., { precision: 0, mode: "date" })` | 应用层两边都是 `Date`；精度截到秒，匹配 SQLite |
| 文本主键 / 外键 | 同名 `text` 主键 / 外键 | 无自增整数主键 |
| 部分唯一索引（memberships 的 `CASE`） | `COALESCE(project_id, '')` 表达式唯一索引 | 保持索引名不变；语义由行为测试覆盖 |

**SQL 默认值必须镜像。** SQLite 迁移里有 `DEFAULT (unixepoch())`、`DEFAULT 'pending'`、`DEFAULT 0/1` 等；裸 SQL（如 `insertCascadeJobIfEligible`）依赖它们。PG schema 在保留 `$defaultFn` 的同时补上等价默认：时间戳用 `.defaultNow()`（列精度 0），枚举/标志用 `.default("pending")` / `.default(0)` / `.default(1)`。漂移测试把默认值纳入比较（规范化 `now()` ↔ `unixepoch()`）。

**时间戳精度。** SQLite 的 `mode: "timestamp"` 在驱动层 `Math.floor(ms/1000)`；PG 用 `precision: 0` 保证存到秒。为避免 PG 四舍五入与 SQLite 截断在 `.5s` 处差一秒，schema 的 `$defaultFn` 统一用 `new Date(Math.floor(Date.now() / 1000) * 1000)`（两种方言共用的 `dbNow()` 辅助）。否则依赖 `createdAt.getTime()` 相等判断“最新快照”的地方（`breaker.ts`、`golden.ts`、`exam.ts`、`llm-calibrations.ts`、`invalidations.ts`）会在 PG 上选出不同行。

`timestamptz` 在 PG 中按 UTC 存储、按连接时区显示；应用层只传/收 `Date`，JSON 序列化仍走 `toISOString()`，与 SQLite 路径一致。

### 4.5 迁移

- `packages/core/drizzle.pg.config.ts`：`dialect: "postgresql"`，`schema: "./dialect/pg/db/schema.ts"`，`out: "./drizzle-pg"`。
- 生成 `drizzle-pg/0000_init.sql` + `meta/_journal.json`，覆盖当前 28 张表；后续 schema 变更用 `drizzle-kit generate` 追加。
- 启动时由 server 执行迁移，读取 `PG_MIGRATIONS_DIR`（默认 `../core/drizzle-pg`，镜像内 `/app/drizzle-pg`）。
- 迁移在专用连接上运行，前后持有 `pg_advisory_lock(<固定 key>)`；失败即启动失败，不接流量。
- 迁移器使用 `drizzle-orm/node-postgres/migrator`，生产账本表为 `drizzle.__drizzle_migrations`。
- `migratePgDatabase(db, dir, { migrationsSchema? })` 暴露可选的账本 schema；测试为每个套件建独立 schema（`test_<uuid>`，`search_path` 指向它）并传同名 `migrationsSchema`，避免共享账本导致第二个套件跳过迁移。生产调用不传，保持 `drizzle`。
- P4 的“不新增迁移”约束只属于 P4；P5 正式引入 PG 迁移历史。

### 4.6 Node server 接入

配置（`packages/server/src/config.ts`）：

```
DATABASE_URL          # 存在即用 Postgres；不存在走 DATABASE_PATH（SQLite）
DATABASE_POOL_SIZE    # 默认 10
PG_MIGRATIONS_DIR     # 默认 ../core/drizzle-pg
```

- 两个都设置时 `DATABASE_URL` 优先，启动日志提示 `DATABASE_PATH` 被忽略。
- `DATABASE_URL` 在日志与错误中必须脱敏（只显示 scheme/host/database，隐去密码）。

适配器 `packages/server/src/db/postgres.ts`：

- `openPgDatabase(url, { poolSize })` → `{ pool, db }`，`drizzle-orm/node-postgres`。
- `unitOfWork`：`db.transaction(async (tx) => { for (const stmt of build(tx)) results.push({ changes: (await stmt).rowCount ?? 0 }); })`。
- `runSql` / `allSql`：`db.execute(query)` 的 `rowCount` / `rows`。
- `migratePgDatabase(db, dir)`：advisory lock + `migrate`。
- Session store：SQLite 路径的 `sessions` 表是 Node 适配器自己在启动时建的（不在 core 迁移里），PG 同理——`ensureSessionSchema(pool)` 执行
  `CREATE TABLE IF NOT EXISTS sessions (token text PRIMARY KEY, data text NOT NULL, expires_at bigint NOT NULL, updated_at bigint NOT NULL)` + 过期索引；`createSessionStore(pool)` 用 upsert / delete 实现同一个 `SessionStore` 接口，TTL 语义不变。

启动器重构（`runtime/bootstrap.ts`）：

```ts
export type DatabaseOpener = (config: ServerConfig) => Promise<{
  db: Database;
  sessions: SessionStore;
  close(): Promise<void>;
}>;

export async function startServer(config = loadConfig(), open: DatabaseOpener = openSqlite): Promise<RunningServer>;
```

- `openSqlite(config)` 保留现有 `openDatabase` + `migrateDatabase` + `ensureSessionSchema`。
- `openPg(config)` 使用 `openPgDatabase` + `migratePgDatabase` + PG session store。
- `buildRuntime(config, db, sessions)` 去掉 SQLite `raw` 参数；队列/调度器/恢复逻辑不变。
- 两个入口：`src/index.ts` → `startServer()`；`src/index-pg.ts` → `startServer(loadConfig(), openPg)`。各自打包，进程只加载一种驱动。

Docker：

- build 阶段增加 `pnpm build:pg`，产出 `dist/server-pg.mjs`；`deploy` 保留 `pg` 生产依赖。
- runtime 阶段复制 `drizzle-pg`。
- 新增 `scripts/docker-entrypoint.sh`：`DATABASE_URL` 非空 → `exec node dist/server-pg.mjs`，否则 → `exec node dist/server.mjs`。
- `CMD ["./docker-entrypoint.sh"]`；SQLite 卷与 `DATABASE_PATH` 默认值不变。

### 4.7 并发保证与错误分类

**隔离级别与重试。** SQLite/D1 靠单语句或串行写保证的不变量，在 PG 的 READ COMMITTED 下不成立（`INSERT … SELECT COUNT(*)` 没有谓词锁）。P5 用 `SERIALIZABLE` + 有界重试保持同样语义：

- `unitOfWork` 与 `runSql` 的写路径都在 `SERIALIZABLE` 事务中执行；只读的 `allSql` 保持默认隔离级别且不参与重试。SQLSTATE `40001`（序列化失败）与 `40P01`（死锁）整段重试，默认最多 6 次尝试（5 次重试），仍失败则原样上抛；重试预算是有界常量，可按实测调整，但不得无界。
- 覆盖的不变量：assignment 名额与 `seq`、API token 上限、最后管理员保护、LLM 投票去重、reuse/invalidation 的条件插入 + 受保护更新。
- 重试是安全的：所有语句本身是条件写（`WHERE … EXISTS/COUNT`），中止后重跑会重新读取状态。
- 代价：极端并发下会出现一次额外的往返；单进程、脉冲式负载下可接受。

**唯一约束错误分类。** 5 处路由靠匹配 SQLite 错误文本返回 409/幂等：

- `routes/auth.ts:64`、`routes/members.ts`、`routes/tasks.ts:50`、`routes/judgments.ts:67`、`routes/arbitration.ts:87`。

PG 的 SQLSTATE 是 `23505`，错误文本与索引名也不同。P5 在 `db/dialect.ts` 增加方言中立的分类器：

```ts
export type UniqueTarget =
  | "users.email"
  | "assignments.pair"
  | "assignments.user"
  | "judgments.assignment"
  | "arbitrations.pair";

export function isUniqueViolation(err: unknown, target: UniqueTarget): boolean;
```

- SQLite 版匹配现有 `UNIQUE constraint failed: <table>.<column>` 文本。
- PG 版解包 `DrizzleQueryError.cause`，看 `code === "23505"` 与 `constraint`（如 `users_email_unique`、`assignments_pair_id_user_id_unique`、`judgments_assignment_id_resample_unique`）。
- 5 处路由改为调用该分类器，HTTP 状态与幂等行为不变。

**SQL 默认值** 与 **时间戳精度** 见 §4.4；漂移测试同时比较列默认值。

## 5. 行为一致性

- **HTTP 契约**：路由、响应形状、错误码、分页/过滤、导出字节不变；PG 只是换 `Database` 实现。
- **排序**：所有 `text` 列使用 `COLLATE "C"`，与 SQLite BINARY 的字节序一致；涉及中文的 `queries.text`（导出）与 `users.name`（QC 列表）有专门断言。
- **时间戳**：应用层 `Date` → JSON ISO 字符串，两种方言相同。
- **事务与并发**：PG 的 `unitOfWork` 是真实事务；写路径使用 `SERIALIZABLE` + 有界重试（§4.7），使 assignment 名额/`seq`、token 上限、最后管理员、LLM 投票去重、reuse/invalidation 条件写在并发下仍然成立。
- **唯一约束**：PG 默认把 NULL 视为互不相等，与 SQLite 相同；memberships 的 tenant 级唯一性用 `COALESCE(project_id, '')` 表达式索引保持。重复邮箱、重复认领、重复 resample/arbitration 继续返回原来的 409/幂等结果（§4.7 的分类器）。
- **默认值与精度**：PG 列带等价 SQL 默认值；时间戳截到秒且应用层用 `dbNow()`，保证 `createdAt.getTime()` 相等判断与 SQLite 一致。
- **`random()`**：两边都存在且语义足够（仅用于抽取下一题）；不要求统计分布一致。
- **健康检查**：`/api/health` 保持 `{ok:true}` 静态语义，不新增 DB 探测，避免改变 Cloudflare 与现有探针行为；DB 不可用时由真实请求暴露错误，启动时连接/迁移失败则 fail fast。

## 6. 测试策略

### 6.1 漂移测试（PG job）

`packages/server/test/pg/schema-drift.test.ts`：

1. 把 SQLite 迁移应用到临时文件库（better-sqlite3），读 `pragma table_info` / `index_list` / `foreign_key_list`。
2. 把 PG 迁移应用到一个全新 schema（`CREATE SCHEMA drift_<uuid>` + `search_path`），读 `information_schema` / `pg_indexes`。
3. 规范化后比较：表集合、列名、非空、**默认值**、主键列序、唯一约束按列集合（显式命名索引保留名称，列级 `.unique()` 与主键只比列序）、外键按 (本地列, 引用表, 引用列) 集合。
4. 类型映射按 §4.4 归一（`text` 忽略 collation、`real` ↔ `double precision`、timestamp ↔ `timestamptz`）；默认值把 `(unixepoch())` 与 `now()` 归一，应用层 `$defaultFn` 不参与比较。
5. 排除 `sessions`（Node 适配器私有）与 drizzle 账本表。

memberships 这类表达式索引只比较名称与唯一性，语义由 §6.3 的并发/行为用例覆盖。

### 6.2 适配器测试（PG job）

`packages/server/test/pg/db.test.ts`：

- `unitOfWork` 提交、回滚（中途抛错后无残留）、多语句顺序与每条 `changes`。
- `runSql` / `allSql` 的 `rowCount` 与行。
- session store：写入、读取、TTL 过期、删除。

### 6.3 HTTP 集成测试（PG job）

`packages/server/test/pg/api.test.ts`：用 `vitest.pg.config.ts` 运行；该配置把 `@queryjudge/core` / `@queryjudge/core/*` 别名到 `.build/core-pg/src/*`，所以测试导入的是覆盖后的 PG schema 与方言模块（`test:pg` 先跑 `build:pg`）。用 `startServer(config, openPg)` 在随机端口启动真实 server（`DATABASE_URL` 指向独立 schema），走 `/v1`：

- 首次 setup → 管理员登录；
- 建项目、导入查询、建人工评分轮次；
- 领取任务、提交判定、触发 finalize；
- `GET /rounds/:id/metrics?per_query=1` 断言 `per_query`；
- 导出 `labels.csv` 字节；
- 并发：同租户并行创建 API token 不超上限；同一 pair 并行认领不超 `human_votes_required`；并行禁用最后两个管理员只有一个成功；重复投递同一 LLM job 只产生一条投票；
- 错误分类：重复邮箱/重复邀请返回 409，重复认领与重复 resample/arbitration 保持幂等；
- 中文 `users.name` / `queries.text` 的排序断言；
- 时间戳断言精确到秒，且同一秒内按 id 决胜的“最新快照”选择与 SQLite 一致。

Docker PG smoke 则直接 spawn 构建产物 `dist/server-pg.mjs`，验证入口脚本与真实二进制。

### 6.4 不做的测试

- 全量 core 892 测试跑 PG：测试夹具与 `SELF` 直接绑定 D1 shim（`test/support/d1.ts`），移植成本高于收益。上述三组测试覆盖迁移、方言 SQL、并发原子性和端到端契约；差距作为后续项目记录。

### 6.5 CI

- 新增 `pg` job：`postgres:17` service，`PG_TEST_URL=postgres://postgres:postgres@localhost:5432/queryjudge_test`；步骤：install → `pnpm build:pg` → `pnpm --filter @queryjudge/server test:pg`。
- `docker` job 增加一个使用 `DATABASE_URL` 的容器（连同一个 PG service），断言 `/api/health` 与 `/v1/health`，验证入口脚本选择。
- 现有 `test` job 增加 `pnpm build:pg` 的产物校验？不：PG 构建只在 `pg` job 做，避免拖慢主测试；`test` job 保持 SQLite 全量。
- tag 发布流不变：npm 包与镜像版本仍由 tag 触发；PG 不改变发布物数量。

## 7. 失败与运维

- 启动顺序：连接 → 迁移（advisory lock）→ session 表 → recovery → 监听。任一步失败退出非零，容器重启。
- 连接串错误、认证失败、迁移失败都打印脱敏后的 URL 与原因；不打印密码。
- 连接池在 `close()` 时 `pool.end()`；SIGINT/SIGTERM 走现有 shutdown。
- 回滚：取消 `DATABASE_URL` 即回到 SQLite；PG 数据不自动回灌（数据迁移是显式非目标）。
- 池大小默认 10；单进程队列并发由 `SCORING_CONCURRENCY` 控制，与 PG 池独立。

## 8. 文件变更概览

新增：

- `packages/core/dialect/pg/db/{schema,schema-judging,schema-query-sets,database,dialect}.ts`
- `packages/core/drizzle-pg/`（迁移 + meta）
- `packages/core/drizzle.pg.config.ts`
- `packages/core/tsconfig.pg.json`
- `packages/server/src/db/postgres.ts`
- `packages/server/src/index-pg.ts`
- `packages/server/tsconfig.pg.json`
- `packages/server/vitest.pg.config.ts`
- `packages/server/test/pg/{db,schema-drift,api}.test.ts`
- `scripts/build-pg.mjs`
- `scripts/docker-entrypoint.sh`

修改：

- `packages/server/src/config.ts`（DATABASE_URL / POOL_SIZE / PG_MIGRATIONS_DIR）
- `packages/server/src/runtime/bootstrap.ts`（opener 注入、`buildRuntime` 签名）
- `packages/server/src/runtime/services.ts`（去掉 raw，接收 sessions）
- `packages/server/package.json`（`pg`、`build:pg`、`test:pg`）
- `packages/core/package.json`（devDeps `pg`/`@types/pg`；drizzle-kit 配置）
- `packages/core/src/db/database.ts`（`DatabaseBatch` 别名 + 新方言辅助签名）
- `packages/core/src/db/schema*.ts`（`$defaultFn` 改用 `dbNow()`）
- `packages/core/src/{judging/reuse.ts,routes/invalidations.ts,routes/exam.ts,db/dialect.ts}`（裸 SQL 收拢；SQLite 版 dialect 增加 `at` 参数与唯一约束分类器）
- `packages/core/src/routes/{auth,members,tasks,judgments,arbitration}.ts`（唯一约束改走分类器）
- `packages/core/src/{demo/seed-base.ts,routes/query-sets.ts}`（`BatchItem<"sqlite">` → `DatabaseBatch`）
- `Dockerfile`、`.github/workflows/ci.yml`
- `.gitignore`（`.build/`）
- `README.md`、`CONTRIBUTING.md`、`CHANGELOG.md`（2.6.0）

不动：

- `packages/worker`、Cloudflare 配置、D1 适配器、`packages/web`、CLI/MCP/api-client。

## 9. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 两套 schema 漂移 | §6.1 漂移测试进 CI，列/索引/外键逐项比较 |
| 覆盖层构建与真实运行不一致 | PG job 构建后跑真实 server；Docker job 用镜像 + PG service 验证入口 |
| `COLLATE "C"` 的 `customType` 在 drizzle-kit/ORM 上有边界 | 先用 2–3 张表做构建 spike；若受阻，回退为迁移 SQL 手工追加 collation，并在 schema 注释声明 |
| 裸 SQL 漏改 | `check:boundary` 增加一条：`unixepoch(` / `RANDOM(` 只允许出现在 `db/dialect.ts`（覆盖层内） |
| PG 事务/死锁错误 | 写路径 `SERIALIZABLE` + 默认 6 次尝试（`40001`/`40P01`）；条件写保证重试安全；仍失败原样上抛 |
| `SERIALIZABLE` 在热点上重试偏多 | 单进程、脉冲式负载；集成测试覆盖并发上限；若实测不可接受，退回按目标加行锁（advisory/`FOR UPDATE`），不改契约 |
| 唯一约束错误文本差异 | `isUniqueViolation` 分类器（SQLite 文本 / PG SQLSTATE+约束名），5 处路由统一走它；PG 集成测试断言 409 与幂等 |
| 时间戳精度/默认值漂移 | `precision: 0` + `dbNow()` + PG SQL 默认；漂移测试比较默认值，排序/“最新快照”有行为断言 |
| 镜像体积增加 | 只有两个 server bundle；`pg` 是纯 JS，增量小 |
| CI 时间增加 | PG job 与现有 job 并行；`test` job 不跑 PG |

## 10. 交付分期

1. **P5.1 方言骨架**：PG schema + 迁移 + 漂移测试 + 方言 SQL 收拢（SQLite 侧行为不变）。
2. **P5.2 运行时**：PG 适配器、session store、config、bootstrap 注入、双构建、Docker 入口、CI `pg` job。
3. **P5.3 验收与文档**：PG 集成测试、Docker PG smoke、README/CONTRIBUTING/CHANGELOG（2.6.0）、终验。

每期结束 SQLite 全量测试与 Cloudflare Demo 保持绿；tag 与推送只在明确要求时执行。

## 11. Builder 检查的裁决

builder 提出 7 个问题，均已在正文落定：

1. **并发保证**：采用 `SERIALIZABLE` + 有界重试（§4.7），不降低现有不变量；代价是热点上多一次往返。
2. **PG 测试如何加载覆盖层**：`vitest.pg.config.ts` 用同名 alias，`test:pg` 先 `build:pg`；Docker smoke 跑真实 `server-pg.mjs`（§6.3）。
3. **唯一约束错误分类**：新增方言中立的 `isUniqueViolation`，5 处路由改走它（§4.7）。
4. **SQL 默认值**：PG schema 补等价默认，漂移测试比较默认值（§4.4、§6.1）。
5. **时间戳精度**：`precision: 0` + `dbNow()` 截秒，保证 JSON 值与“最新快照”选择一致（§4.4）。
6. **测试 schema 隔离**：每套件独立 schema + `migrationsSchema` 参数（§4.5）。
7. **`BatchItem<"sqlite">` 与 server 类型检查**：引入 `DatabaseBatch` 别名，新增 `packages/server/tsconfig.pg.json`（§4.1、§8）。
