# @queryjudge/core

QueryJudge 的平台无关核心包：领域模型、Hono 路由、Drizzle schema 与迁移，以及把存储/队列/凭证等能力抽象出来的 ports。这里不 import `@cloudflare/*`、不读取 `c.env.`、不依赖 `drizzle-orm/d1`；Cloudflare 入口与绑定适配在 `packages/worker`。

## 内容

- `src/`：领域逻辑、HTTP 路由、schema、`Database`/`JobQueue`/`SessionStore` 等 port 定义
- `drizzle/`：D1/SQLite 迁移（`packages/worker/wrangler.toml` 的 `migrations_dir` 指向这里）
- `test/`：普通 Node vitest 套件，直接应用 `drizzle/` 中的真实迁移

## 常用命令

```bash
pnpm --filter @queryjudge/core test
pnpm --filter @queryjudge/core exec tsc --noEmit
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
pnpm --filter @queryjudge/core exec drizzle-kit generate
```

边界门禁扫描 `src/**/*.ts`：禁止 Cloudflare 依赖与 `c.env.`、`db.batch(`、`.run(sql`、未豁免的 `unixepoch()` 以及 `drizzle-orm/d1`。批量写请走 `Database.unitOfWork`，原生 SQL 请走 `runSql` / `allSql`。
