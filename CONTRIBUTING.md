# Contributing

感谢参与 QueryJudge！本文档说明开发流程与协作规范。

## 环境准备

- Node.js >= 22.12（见 `.nvmrc`），pnpm 10
- Cloudflare [wrangler](https://developers.cloudflare.com/workers/wrangler/) CLI（本地开发经 Miniflare 运行 D1/KV/Queues，无需真实 Cloudflare 账号）
- Docker 可选：仅用于本地构建/验证生产镜像，没有 Docker 也能用文末的部署布局检查覆盖同一路径
- Postgres 17 可选：仅 PG 方言与 `server-pg.mjs` 的开发/测试需要（见 [Postgres 方言](#postgres-方言)）；默认 SQLite 开发无需安装

包结构：

- `packages/core`：领域模型 + Hono API + Drizzle schema/迁移（平台无关）
- `packages/worker`：Cloudflare 适配器与入口（D1/KV/Queues/AI）
- `packages/server`：Node 22 + better-sqlite3 + 进程内队列/调度器的自部署运行时
- `packages/web`：Vue 3 SPA，构建产物由两个 runtime 静态托管
- `packages/api-client`：MIT，零运行时依赖的类型化 HTTP 客户端（CLI/MCP 共用）
- `packages/cli`：MIT，命令行 `qj`（建轮/等待/导出/基线对比）
- `packages/mcp`：MIT，包装 REST API 的 stdio MCP server

Cloudflare 本地开发：

```bash
pnpm install

# 首次（或重置 .wrangler/state 后）：应用本地 D1 迁移
pnpm --filter worker exec wrangler d1 migrations apply DB --local

# 终端 1：Worker API（http://localhost:8787）
pnpm --filter worker dev

# 终端 2：前端开发服务器（http://localhost:5173，/api 代理到 8787）
pnpm --filter web dev
```

本地密钥放 `packages/worker/.dev.vars`（已 gitignore，模板见 `packages/worker/.dev.vars.example`）。

Node 运行时本地开发（默认读 `packages/core/drizzle` 与 `packages/web/dist`）：

```bash
pnpm --filter web build
pnpm --filter @queryjudge/server dev    # http://localhost:3000
```

## 测试与构建

- **提交前必须全绿**：

  ```bash
  pnpm -r --workspace-concurrency=1 test              # core / server 普通 Node vitest + worker miniflare 小套件 + mcp + web vitest
  pnpm --filter @queryjudge/core check:boundary       # core 平台边界门禁
  pnpm --filter @queryjudge/core check:boundary:test  # 边界门禁 fixture 测试
  pnpm --filter @queryjudge/core exec tsc --noEmit    # core 类型检查
  pnpm --filter worker exec tsc --noEmit              # worker 类型检查
  pnpm --filter @queryjudge/server exec tsc --noEmit  # server 类型检查
  pnpm --filter @queryjudge/api-client build          # 客户端包构建
  pnpm --filter @queryjudge/cli build                 # CLI 构建（bin 加可执行位）
  pnpm --filter @queryjudge/mcp build                 # MCP 构建
  pnpm check:client-boundary                          # 客户端边界门禁
  pnpm check:client-boundary:test                     # 边界门禁 fixture 测试
  pnpm --filter worker exec wrangler d1 migrations list queryjudge --local  # 本地迁移清单校验
  pnpm --filter web build                             # 前端构建
  pnpm --filter @queryjudge/server build              # Node 运行时构建
  ```

  改动客户端包时，`pnpm -r test` 已包含 api-client / cli / mcp 的单元测试（cli/mcp 的 test 脚本会先构建 api-client）。跨真实 worker 的 MCP + CLI 全链路 smoke 单独运行（需要先构建 `packages/web/dist`，不纳入 `pnpm -r test`）：

  ```bash
  pnpm --filter web build
  pnpm e2e:mcp
  ```

- 本项目按 TDD 开发：新功能/修复先写失败测试，再实现到通过。领域/路由测试在 `packages/core` 以普通 Node vitest 运行，直接应用 `packages/core/drizzle/` 的真实迁移，测试数据经 fixture 隔离；`packages/worker` 只保留入口与 Cloudflare 适配器的 miniflare 小套件；`packages/server` 覆盖 SQLite/队列/调度器/HTTP 静态托管与 bootstrap 测试。
- CI（`.github/workflows/ci.yml`）对每个 push / PR 运行上述测试、边界门禁、类型检查与本地迁移清单校验，单独执行 `pnpm --filter web build`，并用 `docker` job 构建镜像、启动容器验证 `/api/health`、`/v1/health` 与首页；`v*` tag 用于发版：自动更新本仓库的 Cloudflare 演示实例（`wrangler deploy --env demo`）、发布三个 npm 包并推送 GHCR 镜像。部署优先复用该 commit 在 `main` 上成功 CI run 的 `web-dist` 产物，找不到时（tag 打在未推 `main` 的提交上）自动在 tag 上补跑同一套检查，因此直接推 tag 即可发版。

发布使用 `pnpm publish`（不是 `npm publish`），它会把 `workspace:*` 改写成具体版本；tag 发布是幂等的，已存在的版本会跳过。

- npm：需要仓库 secret `NPM_TOKEN`；未配置时发布步骤打印说明并跳过，不会让 tag 失败。
- GHCR：默认用 `GITHUB_TOKEN` 推送 `ghcr.io/<owner>/queryjudge`。若仓库/组织把 Workflow permissions 限制为只读，或 package 的 Actions access 没有本仓库的写权限，推送会 `denied`；此时二选一：
  - 在仓库 Settings → Actions → General 把 Workflow permissions 设为 Read and write，并确认 package 的 Actions access 包含本仓库（Write）；
  - 或创建带 `write:packages` 的 classic PAT，存为 secret `GHCR_TOKEN`（CI 会优先使用它）。

Docker 镜像：

```bash
docker build -t queryjudge .
docker run -d --name queryjudge -p 3000:3000 \
  -v queryjudge-data:/data \
  -e CREDENTIAL_KEY=$(openssl rand -hex 32) \
  queryjudge
```

没有 Docker 时，用同一套部署布局（pnpm deploy → 迁移 + 前端 + `node dist/server.mjs`）验证生产路径：

```bash
set -euo pipefail
OUT=$(mktemp -d)
PID=""
cleanup() { [ -n "$PID" ] && kill "$PID" 2>/dev/null || true; rm -rf "$OUT"; }
trap cleanup EXIT

pnpm --filter web build
pnpm --filter @queryjudge/server build
pnpm --filter @queryjudge/server deploy --legacy --prod "$OUT"
cp -R packages/core/drizzle "$OUT/drizzle"
cp -R packages/web/dist "$OUT/public"

(cd "$OUT" && PORT=3100 DATABASE_PATH="$OUT/data/qj.db" MIGRATIONS_DIR="$OUT/drizzle" \
  STATIC_DIR="$OUT/public" CREDENTIAL_KEY=$(openssl rand -hex 32) node dist/server.mjs) &
PID=$!
for i in $(seq 1 30); do
  if curl -fsS http://localhost:3100/api/health; then break; fi
  sleep 1
done
curl -fsS http://localhost:3100/ | grep -q '<div id="app">'
```

## Postgres 方言

Node server 默认走 SQLite；设置 `DATABASE_URL` 时改走 Postgres。PG 相关开发与验证独立于 SQLite 全量套件：

```bash
pnpm build:pg                                       # 组装 .build/core-pg、类型检查、构建 server-pg.mjs
PG_TEST_URL=... pnpm --filter @queryjudge/server test:pg
```

- **`pnpm build:pg`**：把 `packages/core/src` 与 PG 覆盖层 `packages/core/dialect/pg/db` 组装成 `.build/core-pg`，用 `tsconfig.pg.json` 对 core/server 做专用类型检查，再用 esbuild 打包 `packages/server/dist/server-pg.mjs`。它不修改 SQLite 的 `server.mjs`，也不影响三个 npm 客户端包；发布仍走 `pnpm publish`，没有新增发布物。
- **`PG_TEST_URL` 是强制项**：`test:pg` 在变量缺失时直接非零退出，不静默跳过。它指向一个可 `CREATE SCHEMA` 的 Postgres 数据库；三个套件各自建 `adapter_*` / `api_*` / `drift_*` 临时 schema 并在结束时删除，不会污染 `public`。
- **本地起临时实例**（brew，无需 Docker）：

  ```bash
  brew install postgresql@17
  export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"   # Intel Mac: /usr/local/opt/postgresql@17/bin

  PGDATA=$(mktemp -d)
  initdb -D "$PGDATA" -U postgres --auth=trust --no-locale
  pg_ctl -D "$PGDATA" -o "-p 55432 -k $PGDATA" -l "$PGDATA/server.log" start
  createdb -h 127.0.0.1 -p 55432 -U postgres queryjudge_test

  PG_TEST_URL=postgres://postgres@127.0.0.1:55432/queryjudge_test \
    pnpm --filter @queryjudge/server test:pg

  pg_ctl -D "$PGDATA" stop && rm -rf "$PGDATA"
  ```

  也可以指向现有 PG（需建库权限）；CI 的 `pg` job 用 `postgres:17` service，`PG_TEST_URL=postgres://postgres:postgres@localhost:5432/queryjudge_test`。
- **三个 PG 套件**：`test/pg/db.test.ts`（适配器、并发不变量、session store、重试分类）、`test/pg/api.test.ts`（以 `openPg` 启动真实 server 的 `/v1` 流程）、`test/pg/schema-drift.test.ts`（**漂移门禁**：分别用 SQLite 迁移与 PG 迁移建库，比较表、列类型、默认值、主键、索引与外键，任何漂移即失败）。
- **PG 迁移**在 `packages/core/drizzle-pg`（SQLite 仍在 `packages/core/drizzle`）。core schema 变更后：

  ```bash
  pnpm --filter @queryjudge/core db:generate:pg   # 生成并规范化 PG 迁移
  pnpm build:pg
  ```

  两套迁移都要提交；PG 迁移同样必须幂等、只增不毁。

## 数据库迁移

- schema 定义在 `packages/core/src/db/schema*.ts`；变更后在 core 包生成新迁移（`drizzle.config.ts` 也在 core）：

  ```bash
  pnpm --filter @queryjudge/core exec drizzle-kit generate
  ```

- 迁移文件（`packages/core/drizzle/NNNN_*.sql`）必须**幂等可重跑**、只增不毁（纯 CREATE / ALTER ADD，不 DROP 既有列）；生成后本地 `pnpm --filter worker exec wrangler d1 migrations apply DB --local` 验证，全新空库从 0000 重放也应干净通过。`packages/worker/wrangler.toml` 的 `migrations_dir` 指向 `../core/drizzle`，部署脚本与 apply 命令无需改动。

## 平台边界门禁

`packages/core` 必须保持平台无关：不 import `@cloudflare/*`、不访问 `c.env.`、不走 `drizzle-orm/d1`；批量写走 `Database.unitOfWork`，原生 SQL 走 `runSql` / `allSql`。改动 core 后运行：

```bash
pnpm --filter @queryjudge/core check:boundary
pnpm --filter @queryjudge/core check:boundary:test
```

## 客户端包与发布

`packages/api-client`、`packages/cli`、`packages/mcp` 是独立发布的 MIT 包，只能通过 REST `/v1`（`/api` 为冻结别名）访问服务端：

- 不得 import `@queryjudge/core`、`@queryjudge/server`、`@queryjudge/worker`、`@queryjudge/web` 或 `@cloudflare/*`，也不得把它们写进依赖。`pnpm check:client-boundary` 扫描源码与 `package.json`，`pnpm check:client-boundary:test` 覆盖负向 fixture；改动客户端后必须跑。
- api-client 保持零运行时依赖，只用全局 `fetch` / `AbortSignal.timeout`；三个包的 `engines.node` 都是 `>=20`，仓库与 CI 仍用 Node 22。
- 包版本独立于仓库 tag：当前为 api-client `0.1.0`、cli `0.1.0`、mcp `0.2.0`。发布已存在的版本会被跳过，不会覆盖。

发布由推送 `v*` tag 触发（CI 的 `publish-npm` job + GHCR 推送）。本地预检用 `--dry-run`：

```bash
pnpm --filter @queryjudge/api-client build
pnpm --filter @queryjudge/cli build
pnpm --filter @queryjudge/mcp build
pnpm --filter @queryjudge/mcp publish --dry-run --access public --no-git-checks
```

**必须用 `pnpm publish`，不要用 `npm publish`**：pnpm 会把 mcp 依赖里的 `workspace:*` 改写成实际发布版本；`npm publish` 会原样发出 `workspace:*`，安装方无法解析。发布顺序为 api-client → cli → mcp；重跑同一个 tag 是幂等的，`NPM_TOKEN` 未配置时 job 打印跳过说明而不是失败。GHCR 镜像由同一 tag 推送（`<version>`、`<major.minor>`、`latest`）。

## 提交规范

- 使用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)：`feat: ...` / `fix: ...` / `docs: ...` / `test: ...` / `refactor: ...` / `chore: ...`，可带 scope（如 `fix(worker): ...`、`feat(web): ...`）。
- 一个 commit 做一件事；backlog 分诊修复类每条独立 commit。
- 前端文案一律走语言包（`packages/web/src/locales/zh-CN.ts`，中文优先），不写硬编码字符串。

## Pull Request

1. Fork 后从 `main` 切分支，保持 PR 小而聚焦；
2. 描述里写清动机、方案与验证方式（测试/走查证据）；
3. 确保 CI 绿；如涉及行为变更，同步更新 README 对应章节与 `docs/backlog.md`（若勾掉条目）；
4. 评审意见请逐条回应，修改后追加 commit（不要 force-push 覆盖评审历史，合并前由维护者 squash）。

## 贡献者许可声明（CLA 简版）

**提交贡献即表示你同意：你的贡献按项目当前许可证（AGPL-3.0）以及项目未来的商业双许可条款授权给项目维护者与用户。** 你声明有权提交该贡献（为你本人原创，或你有权按上述条款再授权）。
