# QueryJudge · 搜索相关性测评系统

面向搜索/推荐团队的开源人工相关性测评平台：把"双盲双评 + 专家盲仲裁 + 黄金题质控 + LLM 评分员"的工业级评测流程产品化，让高质量离线搜索测评从昂贵的一次性项目变成便宜的日常回归。

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)

详细设计见 [docs/2026-11-25-search-relevance-evaluation-design.md](docs/2026-11-25-search-relevance-evaluation-design.md)；版本历史见 [CHANGELOG.md](CHANGELOG.md)。

## 在线演示

- 地址：<https://queryjudge.wangzixin1113.workers.dev>
- 一键体验：主页选择身份进入——「以管理员身份体验」或「以标注员身份体验」；也可手动登录，账号 `demo-rater@queryjudge.dev` / `demo-admin@queryjudge.dev`，密码均 `demo2026`
- 标注员：领题判分、我的记录（领取与提交历史）、参加准入考试、查看查询库与评测轮次；管理员：建轮次、配 LLM/搜索源、仲裁（含 AI 级联待仲裁案例）、AI 级联路由报表、绩效报表（含按人/按轮次的判定明细下钻）、查询结果按轮次浏览、项目管理
- 演示项目含 6 个轮次、10 条耳机查询 × Top 10 = **100 对/轮**，六轮共用「耳机类目 · 核心查询集」：人工双盲基线 → AI + 人 → AI 双评 → AI 级联 → 级联回归（待仲裁，运行台焦点）→ 下一版召回（草稿，含 5 个失效待确认）
- 演示重点：R5 第二票一致率 94.4%、黄金题 100%、Token 节省 42%；R6 可直接进入失效队列做 `reuse` / `rejudge`，95 对已自动复用
- 两个 AI 评分员均已完成校准（κ / ECE / 置信度门禁）；审计重评含 1 次翻案修正；标注员登录后有 4 个 R5 审计重评任务
- 运行台焦点优先活动轮次；下方「最近草稿」卡可直达 R6 的失效确认队列。首屏健康卡、深入分析质量卡与轮次详情 QC 卡按模式切换口径：级联显示第二票一致率，人工 / 人机显示人工双评一致率，AI 双评显示 AI 双评一致率
- 成员管理与销毁性操作（删项目、改配置等）被角色与写守卫拦截；演示数据每日 03:17 (UTC) 自动重置，访客产生的数据随之清除
- 只有官方 demo 环境启用演示逻辑：Cloudflare 侧的 `DEMO_MODE` 只写在 `wrangler.toml` 的 `[env.demo]` 块，默认 `wrangler deploy` 的实例，以及 Node 自部署（`DEMO_MODE` 默认 `false`），都没有演示端点、定时重置与写守卫
- demo 模式的密码哈希使用 PBKDF2-SHA256（1,000 次）以适配 Workers Free 的 10ms CPU 限制；仅适用于公开共享的 demo 账号，禁止用于真实租户

## 特性矩阵

| 特性 | 说明 |
| --- | --- |
| 双盲双评 | 每对 (query, 商品) 两名标注员独立判分（0–3），互不可见；低分理由必填 |
| 盲仲裁 | 分歧对进专家仲裁：A/B 匿名随机排序、不能仲裁自己判过的对，终裁覆盖写下一版黄金标签 |
| 增量复用 | 黄金标签指纹跨轮次复用：未变质标签零人力自动复用，变质标签进失效确认队列 |
| 三层质控 | 准入考试把入口、任务内混入黄金题 + 熔断盯过程、双人一致率/Kappa + 抽样重评兜底 |
| 指标报表 | NDCG@k / Precision@k / MRR@k、版本对比升降榜，每个数字可钻取回溯到判定明细 |
| 搜索源接入 | 通用 REST 连接器 + Elasticsearch/Solr 预置模板，建轮次经队列自动抓取召回 |
| LLM 评分员 | OpenAI 兼容 / Workers AI 多模型，human_llm / llm_panel 判定模式，按模型黄金题校准 |
| 绩效·审计·导出 | 标注员/仲裁员/LLM 三视角绩效报表 + CSV，全动作审计日志，项目全量导出 |
| 开放 API token | Bearer 认证继承用户角色，CI/脚本/MCP 的认证底座 |
| 版本化 API | `/v1` 为正式接口；`/api` 保留为 2.4 及更早客户端的冻结别名，行为完全一致 |
| 共享客户端 | `@queryjudge/api-client` 统一 CLI / MCP 的传输层与类型，零运行时依赖 |
| 命令行客户端 | `@queryjudge/cli`（`qj`）：建轮/等待/导出/基线对比，回归时以非零退出码阻断 CI |

## 快速开始（Docker）

前置：Docker。无需 Node、pnpm 或 Cloudflare 账号。

```bash
docker run -d --name queryjudge -p 3000:3000 \
  -v queryjudge-data:/data \
  -e CREDENTIAL_KEY=$(openssl rand -hex 32) \
  ghcr.io/<owner>/queryjudge:latest
```

> 镜像随 `v*` tag 发布到 GHCR（见[发布（npm 包与镜像）](#发布npm-包与镜像)）；如果当前 commit 还没打过 tag，也可以从源码本地构建：
>
> ```bash
> docker build -t queryjudge .
> docker run -d --name queryjudge -p 3000:3000 \
>   -v queryjudge-data:/data \
>   -e CREDENTIAL_KEY=$(openssl rand -hex 32) \
>   queryjudge
> ```

打开 <http://localhost:3000>，**首个注册用户自动成为租户管理员**；此后公开注册关闭，改为管理员在「成员」页邀请。

- `/data` 是持久化卷，SQLite 数据库落在 `/data/queryjudge.db`；容器重建不丢数据（升级镜像后重跑 `docker run` 即可）。
- `CREDENTIAL_KEY` 是搜索源/LLM 凭证的 AES-256-GCM 加密主密钥（32 字节 hex 或 base64，用 `openssl rand -hex 32` 生成）。**不设置时带凭证的写入返回 503 `encryption_not_configured`（fail-closed）**；轮换密钥会使存量密文不可解密，需重新录入各源/各配置凭证。
- 停止并删除容器：`docker rm -f queryjudge`（数据仍在卷中；要连数据一起删用 `docker volume rm queryjudge-data`）。

## Node 自部署（server）

`packages/server` 是平台无关的 Node 22 运行时：默认 `better-sqlite3` + 进程内队列/调度器 + 静态托管 `packages/web/dist`，与 Cloudflare Worker 共用 `packages/core` 的领域逻辑和迁移。设置 `DATABASE_URL` 时，镜像入口会让同一套 server 改连 Postgres（见 [Postgres（可选）](#postgres可选)）。Docker 镜像只是它的打包方式；不用 Docker 也能直接跑。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 监听端口（`0` 表示由系统分配临时端口） |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATABASE_PATH` | `./data/queryjudge.db` | SQLite 文件路径，父目录自动创建（WAL 模式）；设置 `DATABASE_URL` 时被忽略 |
| `DATABASE_URL` | 无 | Postgres 连接串；设置后改用 Postgres（镜像内由入口脚本切到 `server-pg.mjs`）。启动时自动迁移 |
| `DATABASE_POOL_SIZE` | `10` | Postgres 连接池上限（正整数）；SQLite 路径不使用（但非法值仍会报错） |
| `PG_MIGRATIONS_DIR` | `../core/drizzle-pg` | Postgres Drizzle 迁移目录；启动时自动、幂等应用（镜像内为 `/app/drizzle-pg`） |
| `MIGRATIONS_DIR` | `../core/drizzle` | Drizzle 迁移目录；启动时自动、幂等应用 |
| `STATIC_DIR` | `../web/dist` | 前端静态资源目录（`pnpm --filter web build` 的产物） |
| `CREDENTIAL_KEY` | 无 | 搜索源/LLM 凭证加密主密钥；**未设置时带凭证的写入 503 `encryption_not_configured`（fail-closed）** |
| `MASTER_KEY` | 空 | 预留（后续版本敏感凭证），当前无消费方 |
| `DEMO_MODE` | `false` | 演示数据播种、每日重置与轻量 demo 密码哈希；仅限公开演示实例，禁止用于真实租户 |
| `DEMO_RESET_TOKEN` | 无 | 演示重置端点令牌 |
| `SCORING_CONCURRENCY` | `2` | 进程内抓取 + LLM 两个队列**共享**的任务并发上限（正整数，同一时刻两个队列在跑的任务数合计不超过它） |
| `COOKIE_SECURE` | `true` | 会话 cookie 是否带 `Secure`；仅当值**字面为** `false` 时关闭（仅供可信内网的纯 HTTP 部署） |

> **纯 HTTP 远程访问无法保持登录**：session cookie 默认带 `Secure`，浏览器只在 HTTPS（或 `localhost`）下保存它。用 `http://<host>:3000` 从其他机器访问时，请在前面放一个 TLS 反向代理（推荐）；只有完全可信的内网才可设 `COOKIE_SECURE=false`，否则登录看似成功、刷新即掉线。

数据库迁移在进程启动时自动执行，无需单独的 migrate 步骤；SQLite 读 `MIGRATIONS_DIR`，Postgres 读 `PG_MIGRATIONS_DIR`（见 [Postgres（可选）](#postgres可选)）。

### 从源码运行

```bash
pnpm install
pnpm --filter web build                 # → packages/web/dist
pnpm --filter @queryjudge/server build  # → packages/server/dist/server.mjs

CREDENTIAL_KEY=$(openssl rand -hex 32) \
DATABASE_PATH=./data/queryjudge.db \
MIGRATIONS_DIR=./packages/core/drizzle \
STATIC_DIR=./packages/web/dist \
PORT=3000 node packages/server/dist/server.mjs
```

开发模式（`tsx watch`；在 `packages/server` 下运行，相对默认路径即指向 `packages/core/drizzle` 与 `packages/web/dist`）：

```bash
pnpm --filter @queryjudge/server dev    # http://localhost:3000
```

生产部署建议前置反向代理（TLS、域名与压缩），SQLite 文件放在持久卷上，并定期备份 `/data`。

## Postgres（可选）

**SQLite 仍是默认存储。** 设置 `DATABASE_URL` 后，同一个镜像（入口脚本按 `DATABASE_URL` 自动选择 `server-pg.mjs`）改连 Postgres 17；`/v1` 与 `/api` 契约、双盲/仲裁/指标、进程内队列、cron 与 Demo 行为都不变。**没有 SQLite → Postgres 的数据迁移**：PG 从空库开始，注册、导入查询/结果或接搜索源重建数据。Cloudflare 官方 Demo 仍用 D1，与 PG 路径互不影响。

### 用 Docker Compose 启动

```yaml
# docker-compose.yml
services:
  postgres:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: change-me
      POSTGRES_DB: queryjudge
    volumes:
      - queryjudge-pg:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d queryjudge"]
      interval: 5s
      timeout: 5s
      retries: 20
  queryjudge:
    image: ghcr.io/<owner>/queryjudge:latest
    depends_on:
      postgres:
        condition: service_healthy
    ports:
      - "3000:3000"
    environment:
      DATABASE_URL: postgres://postgres:change-me@postgres:5432/queryjudge
      CREDENTIAL_KEY: <openssl rand -hex 32>
volumes:
  queryjudge-pg:
```

把 `<owner>` 换成镜像所属账号、`CREDENTIAL_KEY` 换成 `openssl rand -hex 32` 的输出（PG 密码同理换成自己的），然后：

```bash
docker compose up -d     # 打开 http://localhost:3000
```

也可以直接用已有的 Postgres 起单个容器（无需数据卷，数据在 PG 侧）：

```bash
docker run -d --name queryjudge -p 3000:3000 \
  -e DATABASE_URL=postgres://user:password@postgres.example.com:5432/queryjudge \
  -e CREDENTIAL_KEY=$(openssl rand -hex 32) \
  ghcr.io/<owner>/queryjudge:latest
```

### Postgres 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 无 | Postgres 连接串；设置即启用 PG（镜像入口脚本会切到 `server-pg.mjs`，从源码运行时需显式运行该入口）。同时设置 `DATABASE_PATH` 时以 `DATABASE_URL` 为准，启动日志会提示 `DATABASE_PATH` 被忽略；成功启动的日志只显示 scheme/host/database，不含密码 |
| `DATABASE_POOL_SIZE` | `10` | 连接池上限（正整数）。与 `SCORING_CONCURRENCY` 独立：后者限制进程内抓取/LLM 队列的并发任务数 |
| `PG_MIGRATIONS_DIR` | `../core/drizzle-pg` | PG 迁移目录；镜像内默认 `/app/drizzle-pg`。只有自定义部署布局才需要改 |

### 迁移与运行时语义

- **启动时自动迁移**：连接 → 在专用连接上取 `pg_advisory_lock` → 应用 `PG_MIGRATIONS_DIR` 下的迁移（账本表 `drizzle.__drizzle_migrations`）→ 建 `sessions` 表 → 恢复未完成作业 → 开始监听。连接、迁移、session schema 或监听失败即启动失败、不接流量；启动恢复是 best-effort，失败只记录日志、不阻塞监听。无需单独的 migrate 步骤。advisory lock 只保证同一数据库的并发启动不会并发执行迁移，不代表支持多实例运行（见下）。
- **并发**：写路径（`unitOfWork` 与写 SQL）以 `SERIALIZABLE` 隔离级别执行；遇到序列化失败/死锁（SQLSTATE `40001` / `40P01`）自动重放整个事务，最多 6 次尝试（指数退避 + 抖动）。唯一约束错误按方言统一分类，重复邮箱/邀请仍是 409，重复领取、重复仲裁/重评仍是幂等。
- **单进程**：抓取与 LLM 队列、每小时自愈调度器都在 server 进程内，因此**一个数据库只跑一个 server 实例**；扩容请垂直加资源（`SCORING_CONCURRENCY`、`DATABASE_POOL_SIZE`），不要多副本共享同一 PG。多进程/外部队列不在本版本范围内。
- **回退**：去掉 `DATABASE_URL` 即回到 SQLite 文件；PG 中的数据不会自动回灌，反向也一样。
- **官方 Demo**：Cloudflare 部署（D1 + KV + Queues）保持不变；PG 只影响 Node 自部署。

### 从源码运行（Postgres）

```bash
pnpm --filter web build
pnpm --filter @queryjudge/server build:pg   # → packages/server/dist/server-pg.mjs

DATABASE_URL=postgres://user:password@localhost:5432/queryjudge \
PG_MIGRATIONS_DIR=./packages/core/drizzle-pg \
STATIC_DIR=./packages/web/dist \
CREDENTIAL_KEY=$(openssl rand -hex 32) \
PORT=3000 node packages/server/dist/server-pg.mjs
```

根目录的 `pnpm build:pg` 会先组装并类型检查 PG 覆盖层，再产出同一个 `server-pg.mjs`；SQLite 入口 `server.mjs` 不受影响。

## 官方 Demo 部署（Cloudflare）

### Cloudflare 资源清单

| 资源 | 名称 / 配置 | 用途 | 创建方式 |
| --- | --- | --- | --- |
| D1 数据库 | `queryjudge` | 主存储（Drizzle ORM，迁移在 `packages/core/drizzle`） | `wrangler d1 create` |
| KV namespace | `SESSIONS` | session（随机 256-bit token，7 天滑动过期） | `wrangler kv namespace create` |
| Queue | `search-fetch` | 搜索源抓取（max_batch_size 10、max_retries 3） | `wrangler queues create` |
| Queue | `llm-annotate` | LLM 预标注与黄金题校准 | `wrangler queues create` |
| Cron Trigger | `7 * * * *`（每小时第 7 分） | 自愈扫描：assignment 过期回收 + 楔住 pair 恢复 | `wrangler.toml [triggers]` 已声明，deploy 自动生效 |
| Workers AI（可选） | `[ai]` 绑定 | provider=`workers_ai` 的 LLM 配置 | `wrangler.toml` 已声明 |

secrets 清单：

| 名称 | 必需性 | 说明 |
| --- | --- | --- |
| `CREDENTIAL_KEY` | 用到凭证时必需 | 32 字节 hex（64 字符）或 base64（44 字符）；AES-256-GCM 加密搜索源/LLM 凭证。**未配置时带凭证的写入 503 `encryption_not_configured`（fail-closed）**；轮换会使存量密文不可解密，需重新录入各源/各配置凭证 |
| `MASTER_KEY` | 预留 | 后续版本敏感凭证加密（M1 起预留，当前无消费方） |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` | CI/CD | GitHub secrets，tag 触发的**演示实例**自动部署（见下） |

### 部署步骤

```bash
# 1. 创建 D1 数据库，并把输出中的 database_id 回填到 wrangler.toml
pnpm --filter worker exec wrangler d1 create queryjudge

# 2. 创建 KV namespace，并把输出中的 id 回填到 wrangler.toml
pnpm --filter worker exec wrangler kv namespace create SESSIONS

# 3. 配置主密钥（用于后续版本敏感凭证的 AES-256-GCM 加密；当前版本无消费方，为后续版本预留）
pnpm --filter worker exec wrangler secret put MASTER_KEY

# 3b. 创建搜索抓取队列（wrangler.toml 的 producer/consumer 均指向它）
pnpm --filter worker exec wrangler queues create search-fetch

# 3c. 配置搜索源/LLM 凭证加密主密钥（32 字节 hex，如 openssl rand -hex 32；
#     缺省时带凭证的写入以 503 encryption_not_configured 失败）
pnpm --filter worker exec wrangler secret put CREDENTIAL_KEY

# 3d. 创建 LLM 标注队列（wrangler.toml 的 producer/consumer 均指向它）
pnpm --filter worker exec wrangler queues create llm-annotate

# 4. 应用远程迁移
pnpm --filter worker exec wrangler d1 migrations apply DB --remote

# 5. 构建前端并部署 Worker（产物含前端静态资源）
pnpm --filter web build && pnpm --filter worker deploy
```

> 也可以改用 `packages/worker/scripts/deploy.sh` 一步执行第 4–5 步（需先完成 1–3d 的资源创建与回填）。

### CI/CD

- push / PR：`test` job 串行跑递归测试、core 边界门禁（含 fixture）、core/worker/server 的 `tsc --noEmit` 与本地迁移清单校验；`build-web` job 并行构建前端；`docker` job 构建镜像并起容器做 `/api/health` 与首页健康检查（`.github/workflows/ci.yml`）。同一分支的新 run 会取消旧 run（push 与 PR 共用分组），避免重复消耗。
- 推送 `v*` tag（即发版：更新仓库维护的 **Cloudflare 演示实例**，执行 `wrangler deploy --env demo`，`DEMO_MODE=true`）：preflight 先找该 commit 在 `main` 上成功的 CI run——
  - 找到：复用它的 `web-dist` 产物，不再重复测试/构建；如果 main CI 还在跑，最多等 10 分钟。
  - 找不到（tag 打在尚未推到 `main` 的提交上）：自动在 tag 上跑同一套测试/构建，然后部署。
  - 找到但失败：拒绝部署。
  未配置 secrets 时迁移与部署步骤自动跳过。
- 发版不需要记顺序，直接打 tag 推上去即可；先推 `main` 只是能让部署复用已有产物、更快：

```bash
git tag v1.0.0 && git push origin v1.0.0
```

> 这里的自动部署只更新本仓库的演示实例（`--env demo`），不会更新任何人自部署的实例；自部署请按上面的“部署步骤”自行执行迁移与 `wrangler deploy`。

### Workers AI 绑定注意（M7 已知限制）

Workers AI 走 wrangler.toml 的 `[ai]` 绑定，**生产部署即可用**；本地 `wrangler dev` 默认把 AI 绑定指向 remote（非交互环境需 `CLOUDFLARE_API_TOKEN`），`wrangler dev --local` 下 `env.AI` 不可用——`workers_ai` 配置的本地验证因此受限，`openai_compatible` 不受影响。

## 发布（npm 包与镜像）

本次发版 tag 为 `v2.6.0`；三个客户端包独立演进（版本不随仓库 tag 变化）：

| 包 | 版本 | 许可 | 说明 |
| --- | --- | --- | --- |
| `@queryjudge/api-client` | `0.1.0` | MIT | 零运行时依赖的类型化 HTTP 客户端（Node >= 20） |
| `@queryjudge/cli` | `0.1.0` | MIT | 命令行 `qj`（Node >= 20） |
| `@queryjudge/mcp` | `0.2.0` | MIT | stdio MCP server（Node >= 20） |

推送 `v*` tag 会同时触发两组发布，均不需要额外手工顺序：

- **npm**：按 api-client → cli → mcp 顺序构建并发布。已存在的版本打印 `skip … (already published)` 后继续，因此重跑同一个 tag 是幂等的；未配置 `NPM_TOKEN` 时整个 job 打印跳过说明，不让 tag 失败。
- **GHCR**：构建并推送 `ghcr.io/<owner>/queryjudge:<version>`、`<major.minor>` 与 `latest`；非 tag 的 push / PR 只构建镜像并跑 `/v1/health` 与首页探针，不推送。
- **Cloudflare 演示实例**：同一 tag 还会 `wrangler deploy --env demo`，只更新官方 Demo（详见上节 CI/CD）。

发布使用 **`pnpm publish`**（不是 `npm publish`）：pnpm 会把 mcp 依赖的 `workspace:*` 改写成实际版本，`npm publish` 会原样发出无法安装的 `workspace:*`。本地可用 `pnpm --filter @queryjudge/cli publish --dry-run --access public --no-git-checks` 预检包内容。

```bash
# 本地构建与预检（可选）
pnpm --filter @queryjudge/api-client build
pnpm --filter @queryjudge/cli build
pnpm --filter @queryjudge/mcp build
pnpm check:client-boundary

# 发版：打 tag 并推送（会触发 npm / GHCR / Demo 部署）
git tag v2.6.0 && git push origin v2.6.0
```

> `NPM_TOKEN` 需要 npm 账号的 publish 权限；GHCR 使用仓库内置的 `GITHUB_TOKEN`（需 `packages: write`）。未配置 `NPM_TOKEN` 时 npm job 会打印跳过说明，测试、deploy 预检与非 tag 镜像构建不受影响。

## 接入指南

### API 版本（`/v1` 与 `/api` 别名）

从 2.5.0 起，应用的 REST 接口同时挂在两个前缀上：

- `/v1`：**正式接口**。新代码、CLI、MCP 与 Web 都默认使用它；后续不兼容变更会通过新版本前缀提供。
- `/api`：**冻结别名**。路径、响应形状、状态码、认证与错误语义与 `/v1` 完全一致，供 2.4 及更早的客户端继续使用；本版本不改变其任何可观察行为。

两者由同一套 Hono 路由双挂载，不存在第二套实现。`/api/health` 与 `/v1/health` 都返回 `{"ok":true}`；匿名访问未知路径同样是 401，已认证的未知路径同样是 404，都不会落到 SPA。Node 自部署的 SPA 兜底同时排除这两个前缀。

已发布的旧客户端（如 `@queryjudge/mcp@0.1.x`）继续走 `/api`，无需升级。反过来，**新客户端连接早于 2.5.0 的服务端**时需要显式回退：

```bash
# CLI：写到配置文件，或每次用 --api-prefix /api
qj config set --base-url https://old.example.com --token "$QUERYJUDGE_API_TOKEN" --api-prefix /api

# MCP：在客户端环境变量中设置
QUERYJUDGE_API_PREFIX=/api npx -y @queryjudge/mcp

# api-client：构造时传入
createClient({ baseUrl, token, apiPrefix: "/api" });
```

服务端早于 2.5.0 且未回退时，Node 的 SPA 兜底可能对 `/v1/...` 返回 `index.html`；客户端会识别 2xx HTML 并报 `unexpected_html`，提示升级或设置 `QUERYJUDGE_API_PREFIX=/api`。

### 文件导入

查询导入（每行一条查询），CSV / JSONL 粘贴或上传（≤5MB）：

```csv
text,category,query_type,frequency
无线蓝牙耳机,数码,product_seek,1200
```

结果导入（每行一个 query × 商品，同一 query 的多行即其召回列表）：

```csv
query,product_id,title,category,image_url,price,rank,attrs
无线蓝牙耳机,P1001,XX 降噪蓝牙耳机,数码,https://example.com/p.png,199,1,"{""color"":""黑色""}"
```

- 查询列别名：`text` / `query` / `query_text`；商品列别名：`product_id`、`image_url`（或 `imageUrl`）、`rank`（或 `position`）；JSONL 为每行一个对象，键同上
- 结果导入按 `query` 文本（规范化哈希）匹配查询库，未匹配的查询计入 `queries_unmatched` 并返回样例

### REST 搜索源连接器

配一次连接器，建轮次自动抓召回（`request_tpl` + `response_map`，建/改源时即经 zod 校验；每次抓取请求 10s 超时，计时覆盖到响应体读取完毕）：

- `request_tpl`：`method`（GET/POST）、`path`（拼在 endpoint 之后，变量值做 URL 路径编码，含 `?`/`#` 的查询文本不会逃逸出路径段）、`headers`、`query_params`（URLSearchParams 编码）、`body`（仅 POST）。占位符：

  | 变量 | 内容 |
  | --- | --- |
  | `{{query}}` | 原始查询文本 |
  | `{{query_json}}` | JSON 转义、无外围引号——JSON body 必须用它，含 `"`/`\` 的查询不会破坏 body |
  | `{{size}}` | Top-N |
  | `{{offset}}` | 恒 0（不翻页，只抓 Top-N 一页） |

- `response_map`：`items` 指向结果数组，`fields` 逐字段映射（`product_id` 必填，`title`/`category`/`image_url`/`price`/`attrs` 可选）。路径语法为**最小 JSONPath 子集**：`$` 根、`.key`、`[n]`、`[*]`（数组展开）、`['key']`；语法非法在建源时即 400，路径存在但取不到值一律为 null（`product_id` 为空的行跳过）。结果按 `product_id` 去重（保留首次出现），rank = 去重后序号；数字/布尔标量转字符串，对象/数组为 null
- **预置模板**：`generic` / `elasticsearch` / `solr` 三套（`GET /api/search-source-templates`，登录即可读），前端建源表单按类型预填
- **凭证**：`auth_config: {type: none|header|query, name, value}`——value 以 AES-256-GCM 加密落库（密文格式 `enc:v1:<base64(iv)>:<base64(ct+tag)>`，主密钥 `CREDENTIAL_KEY`，fail-closed），API 响应恒脱敏 `••••`（连密文都不出 Worker）；PATCH 省略/置空 value 保留旧密文，提供新值则重加密；抓取时内存解密，密钥与明文不落 D1、不落日志、不进错误消息
- **连接测试**：`POST .../search-sources/:sid/test {query_text}` 用落库配置真实抓取一次——成功 `{ok:true, count, sample:前3条}`、失败 `{ok:false, error:{code, message}}`，**两种结果均 HTTP 200**；错误分 `invalid_config` / `fetch_failed` / `http_error` / `invalid_json` / `mapping_error` 五类，消息已脱敏

完整语义（建轮次抓取、队列重试、进度可见）见 [功能详解 · M6](#m6-功能清单)。

### LLM 评分员

**判定模式**（建轮次时经 `judging: { mode, llm_config_ids }` 选定，创建后不可改；`llm_config_ids` 须为本项目 enabled 配置，否则 400 `invalid_llm_config`）：

| 模式 | 配置数 | 每 pair 票数 | 人力成本 |
| --- | --- | --- | --- |
| `human`（默认） | 0 | 双人盲评 | 100% |
| `human_llm` | 恰好 1 个 | 1 LLM 票 + 1 人票，一致即定稿、分歧进仲裁 | 省 50% |
| `llm_panel` | 恰好 2 个不同配置 | 两个模型各一票，一致即自动定稿（零人力）、分歧进仲裁 | 0 |
| `llm_cascade` | 恰好 2 个不同配置 | 1 主力 + 按需 1 兜底，分歧进仲裁 | 单票零人工、分歧仲裁 |

**配置管理**：`POST/GET/PATCH/DELETE /api/projects/:id/llm-configs`（写 tenant_admin / project_manager、读登录即可）+ `POST .../:cid/test` 真实试标一次（不落库；成功 `{ok:true, grade, reason}` / 失败 `{ok:false, error:{code,message}}`，均 HTTP 200，错误消息已脱敏）。

**Provider 配置**：

- `openai_compatible`：`endpoint` 填 **base URL**（如 `https://api.openai.com/v1`、`https://api.deepseek.com/v1`），调用时自动去尾斜杠拼 `/chat/completions`；`model` 示例 `gpt-4o-mini` / `deepseek-chat` / `qwen-plus`；`api_key` 可选（无鉴权的自建网关可留空）；请求 30s 超时
- `workers_ai`：**零配置**（无需 endpoint/api_key，走 wrangler.toml `[ai]` 绑定）；`model` 填 Workers AI 模型名（如 `@cf/meta/llama-3.1-8b-instruct`）
- `api_key` 复用凭证加密体系（AES-256-GCM 落库、响应恒脱敏、缺 `CREDENTIAL_KEY` 时写入 503 fail-closed）；PATCH 省略/置空保留旧密文、提供新值重加密——**单向门：已存 key 不可清除只能覆盖**；被判定 / llm_jobs / 校准 run / 未完结轮次引用的配置删除 409 `config_in_use`——退休用 `enabled=false`
- **输出契约**：模型须只输出 `{"grade": <0..max_grade 整数>, "reason": "<一句话>", "confidence": <可选，0..1 小数>}`；`confidence` 缺省记为 null，存在时必须是范围内的 JSON number。解析容忍 markdown fence 与前后散文，非法输出（含非法 confidence）一律 `invalid_response`，不写脏票

**Prompt 模板**：配置级 `prompt_template`（留空用系统默认中文模板），PATCH 修改自动 `prompt_version+1`（改其他字段不动版本）；`llm_jobs` 与校准 run 均快照当时的 prompt_version / model / prompt_template——历史票与校准结果可按版本回溯，**在途消费不受后续 PATCH 影响**。变量表：

| 变量 | 内容 |
| --- | --- |
| `{{query}}` | 查询文本 |
| `{{title}}` / `{{category}}` / `{{price}}` | 商品标题 / 类目 / 价格（空值渲染为 ""） |
| `{{attrs}}` | 商品属性 JSON 串（无属性为 `null`） |
| `{{grading}}` | 按项目 levels（2–5）生成的中文评分量表（如 4 级："0=无关, 1=边缘相关, 2=相关, 3=完全相关"） |
| `{{max_grade}}` | levels−1（grade 上限，0 起） |

**校准工作流（选型）**：建黄金题库 → `POST .../llm-configs/:cid/calibrations` 各候选模型各跑一轮（每 active 黄金题一项，经 LLM 队列消费）→ `GET /api/projects/:id/llm-calibrations[/:rid]` 对比各 run 的 accuracy、weighted κ、ECE 与错题明细选型 → 再以选中配置建 human_llm / llm_panel / llm_cascade 轮次。ECE 按 confidence 十桶计算（覆盖率 <50% 时为 null）；ECE ≤0.15 时 `confidence_gate=1`，超标为 0，无数据为 null。级联置信度触发只认当前 model + prompt_version 的**最新 done run** 且门禁为 1，缺失、过期或失败均 fail-closed。

**级联路由（llm_cascade）**：主力模型先评全部 pair；命中低置信度（受上述校准门禁约束）、重点/新类目或确定性审计抽样的 pair 升级给兜底模型复评，其余凭主力单票定稿。双票一致自动定稿、分歧进人工仲裁；每 pair 的决策、触发器与 confidence 快照写入 `llm_cascade_routings` 供报表和导出回溯。兜底配置不可用时记录 `secondary_unavailable` 并降级为单票定稿，不阻塞轮次。

完整语义（两票汇合、队列拓扑、retry/fallback、覆盖率五桶）见 [功能详解 · M7](#m7-功能清单)。

### API token

开放 API 的 Bearer 认证：给 CI / 脚本 / MCP server 一个不依赖浏览器 session 的凭证入口。

- **创建与查看**：登录后点界面右上角用户区的钥匙图标（直达 `/settings/tokens`，全体登录用户可用）→「创建 token」填用途名（≤64 字符）→ 明文 token（`qj_` + 64 位 hex，共 67 字符）**只在创建时显示一次**，关闭对话框后不可再取，丢了只能吊销重建。列表展示用途名、前缀（前 10 字符）、创建时间、最近使用时间与状态（有效 / 已吊销）；不展示完整明文或哈希
- **认证**：请求带 `Authorization: Bearer qj_…` 即按 token 所属用户解析身份（存在 Bearer 头时优先于 session cookie）；库里只存明文的 SHA-256 摘要，明文不落库。与 session 走同一条 `users.status='active'` 检查——**用户被禁用，其全部 token 请求即刻返回 401 `unauthorized`**；token 无固定有效期，吊销即时生效（软吊销，重复吊销幂等），最近使用时间按小时节流回写
- **权限模型**：token **完全继承所属用户的角色与租户范围**，不额外授予权限——角色门禁、项目级 membership、准入考试等既有校验逐条照常生效。最小权限做法：为 Agent / CI 建**专用角色账号**（按需只给 rater / arbitrator / project_manager membership），用该账号发 token；不要用 tenant_admin 的 token 跑批
- **上限与审计**：每用户有效 token 上限 **20**（已吊销不计），超出 409 `token_limit_reached`——先吊销不用的再建。创建 / 吊销审计以 `entityId` 记录 token id，`detail` 只含名称与前缀，不含明文与哈希
- **管理端点仅 session**：`POST/GET /api/tokens`、`DELETE /api/tokens/:id`；tenant_admin 可用 `GET /api/tokens?all=1` 查看全租户。用 token 调管理端点返回 403 `session_required`——泄露的 token 不能自我复制或自我续命。演示实例的共享演示账号不发 token（创建 403 `demo_guarded`）

```bash
# 列出当前 token 身份可见的项目
curl -H "Authorization: Bearer <your-token>" https://<实例>/api/projects
```

要让 Claude Code / Cursor / Codex 等 Agent 直接操作测评，见下节[开放 MCP](#开放-mcp)——同一套 Bearer token 即其认证底座。

### CLI（`qj`）

`@queryjudge/cli` 把“建轮 → 等待 → 导出 → 与基线对比”做成可进 CI 的确定性命令。安装（Node >= 20）后命令名为 `qj`：

```bash
npm install -g @queryjudge/cli
# 或免安装运行：
npx -y -p @queryjudge/cli qj --help
```

先建一个 API token（见上节），写入配置（优先级：命令行 > 环境变量 > 配置文件）：

```bash
qj config set --base-url https://queryjudge.example.com --token "$QUERYJUDGE_API_TOKEN"
qj config show       # token 只显示末 4 位
qj config path       # 配置文件路径（目录 0700、文件 0600）
```

配置也可完全走环境变量：`QUERYJUDGE_BASE_URL`、`QUERYJUDGE_API_TOKEN`、`QUERYJUDGE_API_PREFIX`（默认 `/v1`）、`QUERYJUDGE_TIMEOUT_MS`。命令一览：

| 命令 | 作用 |
| --- | --- |
| `qj round create --project <id> --name <name> [--search-source <id>] [--query-set <id>] [--top-n <n>] [--judging <json>] [--start] [--wait] [--json]` | 建轮；`--start` 启动，`--wait` 等到 `done`；`--json` 输出 `{"round_id","status"}` |
| `qj round start <round-id>` / `qj round wait <round-id>` | 分开启动与等待（CI 推荐显式两步） |
| `qj export metrics <round-id> [--k 10] [--format json\|csv] [-o <file>]` | 导出指标（CSV 每 query 一行 + `OVERALL`） |
| `qj export labels --project <id> [-o <file>]` | 导出 active 黄金标签 CSV（默认 `labels.csv`） |
| `qj export performance --project <id> [--format json\|csv] [-o <file>]` | 导出绩效报表 |
| `qj export project <project-id> [-o <file>]` | 导出项目 tar.gz（默认 `export.tar.gz`） |
| `qj baseline save <round-id> -o <file>` | 把已 `done` 轮次的指标固化为 `queryjudge.baseline/v1` 快照 |
| `qj compare <round-id> (--baseline-round <id> \| --baseline <file>) [--max-drop 0.02] [--max-query-drop <x>] [--overall-only] [--json]` | 与另一轮或快照比较；回归时退出 1 |

CI 回归示例（基线快照可提交到仓库或作为上一个成功流水线的产物）：

```bash
ROUND=$(qj round create --project "$PROJECT" --name "ci-$GITHUB_SHA" \
  --search-source "$SOURCE" --query-set "$SET" --start --wait --json \
  | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).round_id')
qj compare "$ROUND" --baseline ci-baseline.json --max-drop 0.02
```

退出码：`0` 通过；`1` 回归（仅 `compare`）；`2` 用法、配置、快照格式或前置条件错误（如轮次未 `done`、跨项目比较）；`3` API/网络/超时等运行时错误。完整命令说明与快照格式见 [packages/cli/README.md](packages/cli/README.md)。

### 开放 MCP

`packages/mcp` 提供一个 stdio MCP server（npm 包 `@queryjudge/mcp`，**MIT 许可**，基于 `@queryjudge/api-client`），把既有 REST API 包装成 **3 组 51 个工具**，供 Agent 直接操作测评、参与测评与分析数据。它不另写业务逻辑，也不绕过权限：请求统一带 API token，Worker 的角色检查、项目隔离、准入考试、黄金题混入与熔断逐条照常生效。

**三步接入**

1. **建 token**：登录后点右上角用户区的钥匙图标（直达 `/settings/tokens`）→「创建 token」→ 复制明文（`qj_…`，只显示一次）。建议为 Agent 建**专用角色账号**并发 token，不要用 tenant_admin 的 token 跑日常任务。
2. **配置 Agent**：只需两个环境变量——`QUERYJUDGE_BASE_URL`（实例根地址）与 `QUERYJUDGE_API_TOKEN`（上一步的明文）；可选 `QUERYJUDGE_TIMEOUT_MS`（普通 API 请求的超时毫秒数，默认 `10000`，大文件导入时可调大；CSV / 标签 / 项目导出使用固定的 5 分钟超时，不受此变量影响）。默认走正式接口 `/v1`；连接早于 2.5.0 的服务端时再加 `QUERYJUDGE_API_PREFIX=/api`。三种客户端示例见下。
3. **对话驱动**：例如「列出我的项目」→「用 rater 身份参加准入考试并领一道题判分」→「拉第 3 轮的 NDCG@10 与分类明细」。工具描述写清了角色与前置条件，Agent 会自行按需调用考试、取题、提交与仲裁。

**Claude Code**（CLI；也可在 `~/.claude.json` 的 `mcpServers` 下写等价的 `command` / `args` / `env`）：

```bash
claude mcp add queryjudge \
  -e QUERYJUDGE_BASE_URL=https://queryjudge.example.com \
  -e "QUERYJUDGE_API_TOKEN=<your-token>" \
  -- npx -y @queryjudge/mcp
```

**Cursor**（`~/.cursor/mcp.json`；项目级 `.cursor/mcp.json` 同构）：

```json
{
  "mcpServers": {
    "queryjudge": {
      "command": "npx",
      "args": ["-y", "@queryjudge/mcp"],
      "env": {
        "QUERYJUDGE_BASE_URL": "https://queryjudge.example.com",
        "QUERYJUDGE_API_TOKEN": "<your-token>",
        "QUERYJUDGE_TIMEOUT_MS": "10000"
      }
    }
  }
}
```

**Codex**（`~/.codex/config.toml`）：

```toml
[mcp_servers.queryjudge]
command = "npx"
args = ["-y", "@queryjudge/mcp"]
env = { QUERYJUDGE_BASE_URL = "https://queryjudge.example.com", QUERYJUDGE_API_TOKEN = "<your-token>", QUERYJUDGE_TIMEOUT_MS = "10000" }
```

**工具速览**（完整清单、参数与故障排查见 [packages/mcp/README.md](packages/mcp/README.md)）：

| 组 | 数量 | 代表工具 | 角色要求 |
| --- | --- | --- | --- |
| 参与测评 | 8 | `start_exam`、`next_task`、`submit_task`、`next_arbitration` | 考试与我的记录登录即可；判分需 rater（先通过准入考试）；仲裁需 arbitrator / PM / admin |
| 操作测评 | 34 | `list_projects`、`import_queries`、`create_round`、`start_round`、`resolve_invalidations`、`retry_llm_annotate` | 写操作为 project_manager / tenant_admin；多数只读工具登录即可 |
| 分析数据 | 9 | `get_round_metrics`、`compare_rounds`、`get_round_qc`、`get_performance`、`export_labels_csv` | 报表类为 project_manager / tenant_admin；标签 CSV 与项目读取登录即可 |

**安全注意**

- token 等同账号密码：只放 MCP 客户端的环境变量，不写进仓库、不贴聊天、不进 URL；泄露后立即到 `/settings/tokens` 吊销（即时生效）。
- 按角色建专用账号：Agent 只做标注就给 rater membership，只做仲裁就给 arbitrator，不要把 tenant_admin 的 token 交给 Agent。
- token 不能管理 token：`/api/tokens` 管理端点仅接受浏览器 session，泄露的 token 无法自我复制或续命。
- 单条工具结果超过 256KB 会按 UTF-8 边界截断并附 `truncated: true`；需要完整 CSV 时缩小查询范围，或用 curl 以同一 Bearer token 直连。

## 功能详解

### M1 功能清单

- **首个用户引导**：`GET /api/setup/status` 暴露是否待初始化；首个注册用户自动成为租户管理员（tenant_admin），之后公开注册关闭
- **认证**：注册 / 登录 / 登出 / `/api/auth/me`；argon2id 密码哈希；session（随机 256-bit token，7 天滑动过期，按小时节流续期；Cloudflare 侧存 KV、Node 侧存 SQLite）
- **成员管理**：租户管理员邀请成员、邀请时分配角色（tenant_admin / project_manager / rater / arbitrator）、重置成员密码；`GET /api/roles/available`
- **项目管理**：项目 CRUD，写操作按角色门禁（tenant_admin / project_manager）
- **租户隔离**：全部业务表 `tenant_id` 行级隔离，中间件强制注入
- **数据层**：Drizzle schema（tenants / users / memberships / projects；Cloudflare 走 D1、Node 侧走 SQLite）+ Drizzle ORM，迁移幂等可重跑
- **前端**：Vue 3 + Element Plus；setup / login / 项目 / 成员页面；Pinia 状态管理；vue-i18n 中文优先
- **部署**：Docker 一行起 / Node 自部署（见上） + Cloudflare tag 触发的演示实例部署流水线

### M2 功能清单

- **查询导入**：`POST /api/projects/:id/queries/import`，CSV / JSONL 粘贴或上传（≤5MB）；行按规范化文本哈希去重（库内 + 文件内），返回导入/重复/跳过计数（格式见[接入指南 · 文件导入](#文件导入)）
- **结果导入**：`POST /api/rounds/:id/import-results`（仅 draft 轮次），按 `query` 文本哈希匹配查询库；同轮次内商品快照与 (query, product_id) 比对对幂等去重；未匹配查询与无效行返回计数与样例
- **轮次生命周期**：draft → rating → done；`POST /api/rounds/:id/start`（需已导入比对对）；全部比对对 resolved 后自动完结；`GET /api/rounds/:id/progress` 返回各状态计数与完成百分比
- **双人盲评派发**：`GET /api/projects/:id/tasks/next` 原子领取（条件 INSERT 保证每对最多两人、seq 无竞争），判分 0–3 校验；低分（<2）理由必填（前后端双重校验）
- **分歧仲裁**：两人判分不一致进入仲裁；`GET /api/projects/:id/arbitration/next` 盲仲裁（A/B 匿名且每次随机排序，不含任何判官标识，且不能仲裁自己判过的对）；`POST /api/arbitration/:pairId/submit` 理由必填，覆盖两人原判定并写审计
- **黄金标签版本化**：`finalizePair` 以 D1 batch 原子落库——首写 version=1/active=1，再裁决时旧行置 active=0 并挂 superseded_by，新行 version+1；部分唯一索引保证每 (project, query, product) 至多一条 active 标签
- **标注台** `/tasks`：query + 商品卡 + 0–3 快捷键判分 + 低分必填理由，提交自动领取下一题
- **仲裁台** `/arbitration`：query + 商品卡 + 双方匿名判定 A/B 对比卡 + 裁决判分 + 理由必填，提交自动领取下一案
- **轮次详情** `/rounds/:id`：状态徽标、进度条与各状态计数、draft 时的启动按钮（也是取消向导遗留 draft 轮次的唯一启动入口）、"去标注 / 去仲裁"快捷入口

### M3 功能清单

- **标签复用检测**：结果导入时按 (query, product) 匹配项目的 active 黄金标签——标签指纹与本轮快照指纹一致即自动复用：pair 就地 finalized（`reuse_flag=1`）并写入 `source='reused'` 判定（理由「复用自第 N 版标签」）。复用是引用而非再裁决，不产生新黄金标签版本，原 active 标签保持不动
- **失效检测**：指纹不一致（或 M3 之前的旧标签无指纹，保守处理）的 pair 进入失效确认队列（`invalidated`），暂存旧判分与旧指纹（`prev_grade` / `prev_fingerprint`）；`POST /api/rounds/:id/start` 在队列未清空时返回 409 `unresolved_invalidations`，队列必须清空才能启动
- **队列审查**：`GET /api/rounds/:id/invalidations`（tenant_admin / project_manager）返回查询文本、旧判分、当前快照与上一快照、以及按项目指纹字段逐一对比得出的变更字段（`changed_fields`）；上一快照按"同商品同指纹的最近一次历史快照"启发式查找，无历史快照时 `previous_snapshot` 为 null（前端显示"无历史快照"而非逐字段对比）
- **队列处置**：`POST /api/rounds/:id/invalidations/resolve` 批量处理（仅 draft 轮次，否则 409 `round_not_draft`）——`rejudge` 把 pair 放回 pending 走正常双评并清空暂存；`reuse`（豁免）以暂存旧判分就地 finalized（`reuse_flag=1`），写入 `source='reused'` 判定、理由「豁免复用：<理由>」（理由必填，缺理由 400 `reason_required`），同样不产生新标签版本
- **复用率统计**：`GET /api/rounds/:id/progress` 新增 `reuse` 块——`reused`（自动复用 + 豁免）、`fresh_judged`（本轮实际双评完结）、`invalidated_pending`（队列中待确认）
- **前端**：轮次详情页复用统计条（复用 / 新评 / 待确认）与失效确认队列卡片（多选批量处置、展开行逐字段新旧快照对比、变更字段高亮）；创建轮次向导的导入结果展示复用三分类计数，存在失效时引导先处理队列再启动
- **下架语义**：本轮结果中缺席的商品不产生 pair，其历史黄金标签保持不动（下架不触发失效，也不参与本轮统计）

### M4 功能清单

三层质控：**准入考试**把住入口，**任务内混入黄金题 + 熔断**盯住过程，**双人一致率/Kappa + 抽样重评**兜底结果。

- **黄金题库**：`POST /api/projects/:id/golden-tasks` 手动录入（`query_id` + `product_id` + 判分 + 理由），或以 `from_pair_id` 从已完结比对对收录（取该对 active 黄金标签的判分）；`GET` 列表带查询文本与最新商品快照；`PATCH` 修改理由或下架/重新上架——无 DELETE，下架保留历史作答引用
- **准入考试**：`POST /api/projects/:id/exam/start` 从 active 题库随机抽 min(examSize, 题库量) 题（examSize 默认 30；有未答完批次时幂等返回原批次）；`GET /api/projects/:id/exam/next` 逐题出题（响应不含标准答案与理由）；`POST /api/exam/:assignmentId/submit` 恒回 `{ result: "recorded" }`，不泄露单题对错（防试探）；答完后按 examPassScore（默认 0.85）判定，通过即 upsert `rater_qualifications` 为 qualified（同时清除既往熔断记录），未通过不写状态、可直接再考
- **取题门禁（准入收紧）**：`GET /api/projects/:id/tasks/next` 要求项目级/租户级 rater membership 或 tenant_admin / project_manager 身份（否则 403），且资格必须为 qualified——admin/PM 不豁免，同样要先通过考试；未考试返回 `200 { task: null, qualification: "required" }`，被熔断返回 `"suspended"`，前端据此引导考试或展示暂停提示。M2"任何登录成员均可取题"的口子自此关闭
- **任务内混入**：取题时按 goldenMixRatio（默认 0.05）掷签，命中则改派一题黄金题（kind='golden'；同一标注员 30 天内不重复见同一题，use_count 低者优先）；响应字段集与普通任务逐键一致，提交同走 `/api/tasks/:assignmentId/submit`，只写 golden_results（context='in_task'）并累加 use_count，不触碰 pairs / judgments / gold_labels
- **熔断**：每次 in_task 作答后评估——最近 consecutiveWrong 题全错（默认 2），或最近 windowSize 题正确率低于 minAccuracy（默认 20 / 0.7，样本不足不评估）；action=alert（默认）不写状态、事件由 QC 端点从作答记录推导，action=suspend 将资格原子置为 suspended（保留考试成绩，重新通过考试即解除）
- **双人一致率与 Kappa**：`GET /api/rounds/:id/qc`（tenant_admin / project_manager）——totalJudged / agreed / agreementRate 按"两份 kind='initial' 判定"的比对对统计；Cohen's Kappa 按 assignment seq 排序取双人判分（不足 5 对或 pe=1 时为 null），低于 kappaThreshold（默认 0.6）置 kappaThresholdBreached；golden 块统计本轮创建以来的 in_task 作答（served / correct / accuracy）；suspendedRaters 列出被熔断标注员，alerts 由作答记录重放熔断规则推导触发时刻
- **抽样重评与翻案回流**：`POST /api/rounds/:id/resample`（tenant_admin / project_manager，仅 done 轮次，否则 409 `round_not_done`）从本轮新评完结（reuse_flag=0）的比对对中抽 round(×resampleRatio) 对（默认 0.1，至少 1 对、封顶候选数，Fisher–Yates 洗牌），每对派给一名未参与该对判定/仲裁的 qualified 标注员（在办任务少者优先，无合格人选记 skipped）；在途重评未清时重复触发幂等返回 `{ sampled: 0, skipped: 0, already_in_progress: true }`。重评提交写 source='resample' 判定与 resample_records（原判分取提交时的 active 标签）：与标签一致则零副作用；翻案则 pair 回到 arbitration、轮次 done → arbitrating，仲裁终裁走既有 finalizePair 写下一版黄金标签，轮次随之回到 done。重评任务优先于混入派发，响应字段集同样与普通任务一致
- **前端**：项目新增黄金题库页（`/projects/:id/golden`：录入、从完结比对对收录、下架）与准入考试页（`/projects/:id/exam`：逐题作答、成绩与通过状态）；标注台对 required / suspended 分别展示"去考试"引导与暂停提示；轮次详情页新增 QC 面板（一致率 / Kappa / 黄金正确率 / 熔断名单与事件）与 done 轮次的"抽样重评"触发按钮

### M5 功能清单

指标报表与版本对比：把判定数据变成可比较的指标，且**每个数字都可回溯到判定明细**。

- **轮次指标报表**：`GET /api/rounds/:id/metrics`（tenant_admin / project_manager）。对本轮全部 finalized 比对对实时计算 NDCG@k / Precision@k / MRR@k，输出 overall + by_category + by_query_type 三层聚合（分桶均为频次加权的 NDCG），并附 `graded_pairs` / `total_pairs`（未完结轮次可部分出数）
- **指标口径**：
  - 终判解析：最新仲裁判定 > 复用 > 双评一致；`source='resample'` 的重评判定仅作审计、不参与指标
  - NDCG@k：rank 从 1 开始，DCG = Σ gain/log₂(rank+1)；增益 `gain=exp` 为 2^grade−1（默认），`gain=linear` 为 grade 本身；IDCG 取同一批 rank≤k 判分降序重排的 DCG，**IDCG=0（全部 0 分）时 NDCG 定义为 0**
  - Precision@k / MRR@k：以 `relevance_threshold` 为相关线（默认 max(1, levels−2)，4 级制下即 2）；Precision 分母为 min(k, 召回数)——短列表不受截断惩罚；MRR 取首个相关结果的倒数排名
  - 聚合：按 `weight=frequency`（默认，query 频次缺失按 1）或 `weight=none` 加权的算术平均；某 k 无任何贡献 query（空轮次）时聚合为 null；category/query_type 为 null 的 query 不进任何分桶
- **覆盖率**：响应中的 `coverage` 按定稿来源分桶——`reused`（指纹复用 + 豁免复用）、`human_agreed`（双评一致）、`arbitration`（仲裁定稿），三桶之和等于 `graded_pairs`；外加 `llm_confirmed`（恒为 0，LLM 裁判尚未接入）与 `resample_overturns`（本轮抽样重评中的翻案数，审计口径、不影响前三桶）
- **版本对比**：`GET /api/rounds/:a/compare/:b?k=10`（同项目两轮，否则 404）。以固定口径（exp 增益 + 频次加权 + 默认阈值）计算两轮 overall NDCG@k 与**逐 query 对比**：per_query 取两轮已评 query 的并集，单侧缺席为 null（不 coerce 为 0），delta = b − a 仅在双侧都有值时存在；排序为 delta 降序在前（升幅榜在顶、降幅榜在尾），无 delta 的行按 query 文本升序
- **钻取追溯**：`GET /api/rounds/:id/queries/:queryId/judgments`——指标数字 → query → pair → 判定行的回溯链路。返回该 query 在本轮的**完整召回列表**（rank 升序，含未完结对，其 final_grade/final_source 为 null）；final_grade/final_source 与指标端点完全同源（同一 resolveRoundGrades 解析）；judgments 列出该对的全部判定（含 resample 审计行，时间升序，judge_name 已解析，复用判定无判官为 null）；`resample` 块挂载该对在本轮的最新翻案记录（original_grade / regrade / overturned），无则 null
- **前端**：轮次详情页新增指标报表卡（overall 三指标 + 分类/类型分桶 + 覆盖率条）与轮次对比卡（选择基线轮次 → 升降榜，行内可展开钻取面板查看商品级判定明细）

#### 默认参数表

| 参数 | 端点 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `k` | metrics | `5,10,20` | 逗号分隔的正整数列表，去重升序 |
| `k` | compare | `10` | 单个正整数（对比只算 NDCG@k） |
| `gain` | metrics | `exp` | `exp` = 2^grade−1；`linear` = grade |
| `weight` | metrics | `frequency` | `frequency` = query 频次（缺失按 1）；`none` = 等权 |
| `relevance_threshold` | metrics | `max(1, levels−2)` | Precision/MRR 的相关线，须小于 levels |
| （compare 口径） | compare | 固定 exp + frequency + 默认阈值 | 保证跨轮可比，不开放参数 |

### M6 功能清单

搜索源接入：把"导文件建轮次"升级为"配一次连接器、建轮次自动抓召回"。抓取轮次与文件导入轮次同权进入标注闭环——复用检测、双人盲评、仲裁、指标报表全链路一致（与文件导入共用同一 `persistQueryResults` 落库语义）。连接器配置（模板变量 / 响应映射 / 凭证 / 连接测试）见[接入指南 · REST 搜索源连接器](#rest-搜索源连接器)。

- **搜索源管理**：`POST/GET/PATCH/DELETE /api/projects/:id/search-sources`（tenant_admin / project_manager）——名称、类型（`generic` / `elasticsearch` / `solr`）、endpoint、`auth_config`、请求模板与响应映射；源被任一轮次引用时删除返回 409 `source_in_use`；`GET /api/search-source-templates` 返回三套预置模板（登录即可读，前端建源表单按类型预填）
- **建轮次自动抓取**：`POST /api/projects/:id/rounds` 带 `search_source_id`（可配 `top_n`，默认 20、上限 100）→ 轮次以 `collecting` 状态创建，为项目查询库每条 query 建一行 fetch_jobs 并投递一条队列消息（先行后消息，消费者永远不会看到无 job 行的消息）；查询库为空 409 `no_queries`（否则零 job 零消息的轮次会永远停在 collecting）；collecting 轮次拒绝文件导入与启动（均 409 `round_collecting`），两路数据不混轮
- **队列拓扑与重试语义**：`search-fetch` 队列（wrangler.toml 声明 producer/consumer，max_batch_size 10、max_retries 3）。消费者逐消息：幂等跳过已决 job（at-least-once 投递不会重复落库）→ 解密凭证 → 连接器抓取 → 落快照与比对对 → 标记 success/failed（attempts+1，错误落 fetch_jobs.error、已脱敏）。**消息级（业务）失败 ack**——重试状态在 fetch_jobs 行而非队列重投；单 query 失败只影响自己（部分失败），attempts≥3 永久 failed。**系统性/基础设施异常（如 D1 故障）不 ack、走 `retry()` 队列重投**——瞬时故障由重投覆盖，重投时若 job 已决则仅补跑轮次收尾（复用检测 + 翻 draft），不会重复抓取。**轮次 pending job 清零时**消费者统一跑一次 M3 复用检测并把轮次翻回 `draft`（全部失败也会翻，失败在进度里可见）；`POST /api/rounds/:id/fetch/retry`（collecting/draft 可调用）把 failed job 与**超龄（10 分钟）pending 搁浅 job** 一并重置为 pending（attempts 归零、错误清空）并重投消息，轮次随之回到 collecting 直至再清零
- **进度可见**：`GET /api/rounds/:id/progress` 新增 `fetch` 块（`total/pending/success/failed`；文件导入轮次恒为 null），复用统计沿用 M3 `reuse` 块——抓取轮次建完即可见 `reused`/`fresh_judged`/`invalidated_pending` 三分类
- **前端**：搜索源管理页 `/projects/:id/search-sources`（模板预填的建源表单、连接测试、编辑/删除）；建轮次向导可选"搜索源 + Top-N"或沿用文件导入；轮次详情 collecting 期间轮询展示抓取进度（success/failed 计数）并提供失败重试入口

#### 部署注意（M6）

- 队列 `search-fetch` 需先创建（部署节第 3b 步），否则 wrangler deploy 会因绑定缺失失败
- `CREDENTIAL_KEY` 用 `wrangler secret put` 配置（部署节第 3c 步），本地开发放 `packages/worker/.dev.vars`（模板见 `.dev.vars.example`）；轮换密钥会使存量密文不可解密（test 端点报 `credential_error`），需重新录入各源凭证

### M7 功能清单

LLM 评分员：把"每对必双人"升级为可配置的判定模式——LLM 先评、人机/双机两票汇合，一致零人力或省一半人力，分歧仍走匿名仲裁；配套多模型配置、故障 retry/fallback 与按模型黄金题校准。判定模式 / Provider 配置 / Prompt 模板 / 校准工作流见[接入指南 · LLM 评分员](#llm-评分员)。

- **两票汇合（人机同路径）**：`resolvePairVotes` 对人工提交与 LLM 队列消费者是同一条汇合逻辑——同分按票源定 gold source（human+human=`human`、llm+llm=`llm`、人机混合=`human_llm`）并走既有 `finalizePair` 版本化；异分进仲裁，仲裁终裁覆盖写下一版黄金标签（M2 语义不变）。指标终判解析优先级不变（仲裁 > 复用 > 两票一致）
- **队列拓扑**：`llm-annotate` 队列（max_batch_size 10、max_retries 3，与 search-fetch 并列；`[ai]` 绑定同文件声明）。三个入队钩子——结果导入（import-results）、搜索抓取轮次收尾、失效确认 rejudge——为轮次每个 pending pair × 每个启用配置建一条 `llm_jobs` 行（快照 prompt_version/model/prompt_template）+ 一条 `{kind:'pair'}` 消息（**行先于消息**；`(round, pair, config)` 唯一键去重，重复钩子不双投）。消费者语义与 M6 一致：业务失败（LLM 错误 / 配置被禁用或删除 / 凭证缺失 / 数据缺失）attempts+1 记 failed（错误脱敏）并 ack——**job 行即重试状态**；系统性异常（如 D1 故障）`message.retry()` 走队列重投；`MAX_LLM_ATTEMPTS=3` 仅守住被手工重置回 pending 且 attempts 已达上限的行，`annotate/retry` 会先把 attempts 重置为 0，正常重试不受旧次数阻塞；写票用条件 INSERT（pair 仍在 pending/rating、该配置尚无票且对应 job 仍是同代 pending），at-least-once 重投不重复出票；出票后与人工提交跑同一汇合。校准消息 `{kind:'golden'}` 同队列消费：每 active 黄金题一项，业务失败记项 failed，全部终态后 run 经守卫 UPDATE 恰好一次翻 done
- **retry / fallback（故障语义）**：`POST /api/rounds/:id/annotate/retry` 把 failed 与超龄（10 分钟）pending 的 llm_jobs 重置重投（attempts 归零重计、错误清空；任意轮次状态可调；空集 `{retried:0}` 不报错；队列绑定缺失 503 先于任何重置——不会把 pair 搁浅成永不解决的 pending）。`POST .../annotate/fallback` 对"总票数不足 2 且已有 failed job"的 pair 按 `现有人票数 + (2 - 总票数)` 重算 `human_votes_required`（零票→2、一票 LLM→1、一票人工→2），保留已有票并按 pair 原子删除其全部 llm_jobs：部分或全部 LLM 故障都有人工完成路径，在途迟到结果不会写出第三票；幂等（二次 `{demoted:0}`）。`GET /api/rounds/:id/progress` 为 PM/admin 提供 `llm: {total,pending,success,failed} | null`（无 job 轮次为 null）；rater/arbitrator 响应不含 judging/llm 元数据
- **黄金题校准（选型工作流）**：`POST .../llm-configs/:cid/calibrations` 对项目 active 黄金题库跑一轮（每题一项，快照 model + prompt_template + prompt_version，经同一 LLM 队列消费）；`POST /api/projects/:id/llm-calibrations/:rid/retry` 将 running run 的 failed 与超龄 10 分钟 pending items 重置重投（attempts=0、error=null；done run 409 `run_not_retryable`）；`GET /api/projects/:id/llm-calibrations[/:rid]` 列出各 run 的 total/done/correct/accuracy（run 列表最新在前）与逐题明细（query / 商品 / expected / llm / 对错 / 理由）。同配置有 running run 时 409 `calibration_running`（不同配置可并行）；无 active 黄金题 400 `no_golden_tasks`
- **覆盖率五桶**：metrics 的 `coverage` 扩为五桶——`reused`（指纹/豁免复用）、`human_agreed`（双评一致）、`human_llm`（人机一致）、`llm`（双机一致）、`arbitration`，五桶之和 = `graded_pairs`；`resample_overturns` 仍为审计行。`gold_labels.source` 相应新增 `human_llm` / `llm` 两值（存量 `human` / `arbitration` 语义不变；`human_agreed` 仅是报表层桶名）
- **前端**：项目新增 LLM 配置页（`/projects/:id/llm-configs`：配置 CRUD 与启停、测试对话框、校准发起与 runs 对比列表、错题红标明细弹窗）；建轮次向导新增"判定模式"步（三模式单选、配置下拉互斥、未校准模型提醒、轮次创建后模式锁定）；轮次详情新增 LLM 投票进度块与"重试失败 / 降级为双人"操作（降级有后果确认对话框）；覆盖率条改五桶展示

#### 部署注意（M7）

- 队列 `llm-annotate` 需先创建（部署节第 3d 步），否则 wrangler deploy 会因绑定缺失失败
- LLM `api_key` 与 M6 搜索源凭证共用 `CREDENTIAL_KEY`；轮换密钥同样会使存量 LLM 配置密文不可解密（test 端点报 `credential_error`），需重新录入各配置 key
- Workers AI 走 wrangler.toml 的 `[ai]` 绑定，生产部署即可用；本地 `wrangler dev` 默认把 AI 绑定指向 remote（非交互环境需 `CLOUDFLARE_API_TOKEN`），`wrangler dev --local` 下 `env.AI` 不可用——workers_ai 配置的本地验证因此受限，`openai_compatible` 不受影响

### M8 功能清单

绩效、审计、导出与自愈：让评测团队的产出可度量、行为可审计、数据可带走。

- **绩效报表**：`GET /api/projects/:id/performance?from=&to=&round_id=`（PM/admin）——标注员（完成量 / 日均完成 / 双人一致率 / 被仲裁推翻率 / 重评翻案率 / 黄金题准确率）、仲裁员（仲裁量 / 维持率）、LLM 评分员（判分量 / 被推翻率 / 与定稿一致率）三视角实时计算（不落缓存表）；率值分母为 0 输出 null；`GET .../performance.csv` 同参 CSV（UTF-8 BOM、三段分块、率值 3 位小数）。前端 `/projects/:id/performance`：时间范围 + 轮次筛选条、三排行榜、CSV 下载
- **审计日志**：`audit_logs` 表 + 22 个动作埋点（判定/仲裁提交、失效处置、熔断、项目/搜索源/LLM 配置/黄金题/轮次/成员管理、导出、Cron 自愈）；best-effort 写入（审计失败不阻塞业务），detail 不含凭证、密码哈希等敏感值；`GET /api/projects/:id/audit-logs`（PM/admin，action/entity/时间过滤，每页 50）
- **项目全量导出**：`GET /api/projects/:id/export`（PM/admin）→ tar.gz 同步生成（18 个实体各一个 JSONL + `manifest.json` 计数；>20MB 413 `export_too_large`）；**凭证字段导出密文原文**（导出包流转不泄明文，换实例需重录凭证）；导出写审计。`GET /api/projects/:id/labels.csv`（登录即可）——active 黄金标签六列 CSV（query_text / product_id / grade / source / version / updated_at）
- **Cron 自愈**：每小时第 7 分触发（`crons = ["7 * * * *"]`）——领取超 24h 未答的 assignment 置 `expired` 并释放名额（pair 可被重新派发）；提交后崩溃楔住（assignment submitted 但无 judgment）的置回 `assigned` 让评分员重答；两扫描均写审计（detail 含计数），幂等可重入
- **正确性修复**：仲裁 `pair_id` 部分唯一索引（并发仲裁幂等兜底）、重评判定部分唯一索引（并发重试不双写）、compare 自比 400、collecting 轮次无 retryable job 时 retry 端点补触发收尾、并发同意定稿恰一个金标版本（测试钉死）
- **前端 UX 修复**：collecting 轮询连续失败 3 次自动停止（保留手动重试）、members 页路由级角色守卫（无权限 → 403 提示页）、判分快捷键提示按项目 levels 动态化、翻案/失效处置后报表与对比面板联动刷新、zod 校验失败统一 `{ error: "invalid_params", issues }` 错误包络

## 架构总览

Monorepo 分层：`packages/core`（领域模型 + Hono 路由 + schema/迁移，平台无关）、`packages/worker`（Cloudflare 适配器与入口）、`packages/server`（Node 22 + SQLite 自部署运行时）、`packages/web`（Vue 3 SPA，构建产物由两个 runtime 静态托管）、`packages/api-client`（CLI/MCP 共用的类型化 HTTP 客户端）、`packages/cli`（CI 命令行 `qj`）、`packages/mcp`（stdio MCP server）。同一套 core 领域逻辑、HTTP 路由与迁移可在 Cloudflare 与 Node 两种 runtime 上运行；客户端只依赖 REST `/v1`（`/api` 为冻结别名），不 import core/server/worker。

```
packages/core        领域模型 + Hono API + Drizzle schema/迁移（不依赖 Cloudflare）
packages/worker      Cloudflare 适配器：入口、D1 客户端、KV/Queues/AI 绑定
packages/server      Node 22 运行时：better-sqlite3、进程内队列/调度器、静态托管
packages/web         Vue 3 SPA，构建产物由 Cloudflare Worker 或 Node server 静态托管
packages/api-client  MIT：零依赖类型化 HTTP 客户端（CLI/MCP 共用）
packages/cli         MIT：命令行 qj（建轮/等待/导出/基线对比）
packages/mcp         MIT：包装 REST API 的 stdio MCP server
```

```
┌────────────────────────── Cloudflare ──────────────────────────┐
│                                                                │
│  Workers (Hono，packages/core 领域/HTTP + worker 适配)         │
│  ├── /v1/*         正式 API（/api 为冻结别名）                 │
│  └── ASSETS        托管 packages/web/dist（Vue 3 SPA）          │
│       │                                                        │
│  D1 (SQLite)  ←── Drizzle ORM，迁移在 packages/core/drizzle    │
│  KV           ←── session（随机 256-bit token，7 天滑动过期）  │
│  Queues       ←── search-fetch（M6：建轮次投递，消费者抓搜索源）│
│               ←── llm-annotate（M7：LLM 预标注与校准投递消费） │
│  Workers AI   ←── [ai] 绑定（M7：provider=workers_ai 的模型）  │
│  Cron         ←── 每小时自愈（M8：assignment 回收 + 楔住恢复） │
│                                                                │
└────────────────────────────────────────────────────────────────┘

┌──────────────────── Node 自部署（packages/server）────────────────────┐
│                                                                │
│  @hono/node-server（与 Worker 共用 packages/core 的 Hono 应用） │
│  ├── /v1/*         正式 API（/api 为冻结别名）                 │
│  └── STATIC_DIR    托管 packages/web/dist（Vue 3 SPA）          │
│       │                                                        │
│  SQLite (better-sqlite3 + WAL)                                  │
│       ←── Drizzle ORM，启动自动应用 packages/core/drizzle       │
│  进程内队列  ←── search-fetch / llm-annotate                    │
│  调度器      ←── 每小时自愈 + 可选演示数据重置                  │
│  会话        ←── sessions 表（随机 256-bit token，滑动过期）    │
│                                                                │
└────────────────────────────────────────────────────────────────┘

packages/web（Vue 3 + Vite + Element Plus + vue-i18n）
  构建产物 → packages/web/dist → 由 Worker 或 Node server 静态托管，/v1 走同源（/api 为别名）
```

- 全栈同源部署：前端 `vite build` 产物由 Cloudflare Worker 的 `[assets]` 或 Node server 的 `STATIC_DIR` 托管，无独立静态站点；core 代码经 `@queryjudge/core` workspace 依赖打包进对应 runtime。
- Node 存储二选一：默认 SQLite 文件；设置 `DATABASE_URL` 时同一进程改连 Postgres（见 [Postgres（可选）](#postgres可选)）。Cloudflare 侧的 D1 路径不变。
- 多租户行级隔离：所有业务表带 `tenant_id`，请求经中间件强制注入租户条件（自部署默认单租户）。
- 认证：邮箱 + 密码（argon2id）；session 在 Cloudflare 侧存 KV、Node 侧存 SQLite `sessions` 表。首个注册用户自动成为租户管理员，此后公开注册关闭，改为管理员邀请。

**状态机简述**：

- 轮次：`draft → rating → done`；搜索源轮次先经 `collecting`（队列抓取中）再翻 `draft`；出现分歧仲裁时 `rating ↔ arbitrating`；done 轮次重评翻案回 `arbitrating` 再回 `done`
- 比对对：`pending → rating → arbitration → finalized`；指纹变质的复用候选进 `invalidated` 失效确认队列（清空才能启动轮次）
- 黄金标签：版本化（version 递增、每 (project, query, product) 至多一条 active），任何指标数字可回溯到判定明细

### 技术栈与要求

- Node.js >= 22.12（见 `.nvmrc`），pnpm 10；生产自部署可用 Docker（见[快速开始](#快速开始docker)），无需本地 Node
- 两种 runtime：Cloudflare Workers + D1 + KV + Queues + Cron（[wrangler](https://developers.cloudflare.com/workers/wrangler/) CLI），或 Node 22 + 进程内队列/调度器（存储默认 better-sqlite3，可选 `pg` 连 Postgres 17）
- Core：Hono + Drizzle ORM + zod（平台无关）；Worker：Cloudflare Workers 适配层（D1/KV/Queues/Cron）；Server：Node 适配层（better-sqlite3 或 pg / 进程内队列 / SQLite 或 PG session）；Web：Vue 3 + Vite + Element Plus + Pinia + vue-i18n

## 开发

```bash
# 首次（或重置 .wrangler/state 后）：应用本地 D1 迁移
pnpm --filter worker exec wrangler d1 migrations apply DB --local

# 终端 1：Worker API（Miniflare 本地运行 D1/KV/Queues）
pnpm --filter worker dev        # http://localhost:8787

# 终端 2：前端开发服务器（/api 代理到 8787）
pnpm --filter web dev           # http://localhost:5173
```

Node 运行时（`packages/server`）的开发与自部署见 [Node 自部署（server）](#node-自部署server)。

常用命令：

```bash
pnpm -r --workspace-concurrency=1 test              # 全部测试（core / server 普通 Node vitest，mcp / web / worker 各自套件）
pnpm --filter @queryjudge/core check:boundary       # core 平台边界门禁
pnpm --filter @queryjudge/core check:boundary:test  # 边界门禁 fixture 测试
pnpm --filter @queryjudge/core exec tsc --noEmit    # core 类型检查
pnpm --filter worker exec tsc --noEmit              # worker 类型检查
pnpm --filter @queryjudge/server exec tsc --noEmit  # server 类型检查
pnpm --filter @queryjudge/api-client build          # 客户端包：api-client
pnpm --filter @queryjudge/cli build                 # 客户端包：qj（bin）
pnpm --filter @queryjudge/mcp build                 # 客户端包：MCP server
pnpm check:client-boundary                          # 客户端不得依赖 core/server/worker/web 或 @cloudflare/*
pnpm e2e:mcp                                        # 真实 worker + MCP + CLI 全链路 smoke（先构建 web）
pnpm --filter web build                             # 前端构建到 packages/web/dist
pnpm --filter @queryjudge/server build              # Node 运行时构建到 packages/server/dist/server.mjs
pnpm build:pg                                       # 组装/类型检查 PG 覆盖层并构建 packages/server/dist/server-pg.mjs
PG_TEST_URL=... pnpm --filter @queryjudge/server test:pg  # Postgres 适配器/HTTP/漂移门禁套件
pnpm --filter @queryjudge/server dev                # Node 运行时开发模式（tsx watch）
pnpm --filter @queryjudge/core exec drizzle-kit generate   # schema 变更后生成迁移到 packages/core/drizzle/
```

worker 的 miniflare 测试套件读取 `packages/core/drizzle` 的迁移；`wrangler.toml` 的 `migrations_dir` 同样指向该目录。

- 贡献流程与规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 设计文档与各里程碑实施计划：`docs/2026-11-25-search-relevance-evaluation-design.md`、`docs/superpowers/plans/`；打磨清单（backlog）见 `docs/backlog.md`。

### 目录结构

```
packages/core      领域模型 + Hono API + Drizzle schema/迁移 + 普通 Node vitest 测试
packages/worker    Cloudflare 适配器（入口/D1 客户端/绑定）、wrangler.toml、miniflare 小套件
packages/server    Node 22 运行时（better-sqlite3/进程内队列/静态托管）+ esbuild 打包
packages/web       Vue 3 SPA，构建产物输出到 packages/web/dist
packages/api-client MIT 类型化 HTTP 客户端，CLI/MCP 共用
packages/cli       MIT 命令行 qj（CI 回归）
packages/mcp       MIT stdio MCP server，包装 REST API
docs/              设计文档与各里程碑实施计划
Dockerfile         多阶段构建：前端 + server 打包 → 精简运行时镜像
.github/workflows/ CI（test + build-web + docker + tag 触发的 deploy）
```

## 已知限制

- 标注任务领取后 24 小时内仍占用名额；超时未提交由每小时 Cron 标记为 expired 并释放给其他评分员。原评分员的 expired 行会保留，因此不会被重派同一 pair。
- 仲裁 A/B 排序不持久化，同一案件刷新后 A/B 可能换位（盲仲裁的有意设计）。
- 失效队列的上一快照查找是"最近同指纹快照"启发式，跨轮次复用同一商品时以最晚捕获者为准。
- 熔断 action=alert 的触发事件不落独立表，QC 面板的 alerts 由作答记录按当前 breaker 配置重放推导；调整配置后历史事件的重放口径随之变化（suspend 记录不受影响）。
- 黄金题"30 天内不重复"按作答时间简单窗口去重，且考试与任务内作答合并计算（考过的题 30 天内不再混入）。
- 准入考试不防泄题：题目面向全体应考标注员随机抽取，按内部团队互信假设设计。
- 翻案/重评记录暂无独立列表 UI：翻案的可观测性由轮次状态回退、仲裁队列与 M5 钻取端点（pair 级 resample 块）覆盖，跨 query 的翻案列表列入后续 bad case 范畴。
- 指标为请求时实时计算，未落表缓存：规模假设为单轮千级 pair；更大规模或历史快照固化需求出现时再引入 metric_reports 表。
- compare 的 per_query delta 是"同一 query 在两轮各自召回集上的 NDCG 变化"：两轮商品集可不同（M3 下架/上新语义），delta 读作该 query 的搜索质量变化，不是逐商品 diff。
- by_category / by_query_type 分桶只聚合 NDCG；Precision/MRR 的分桶下钻留待需要时再加。
- `@cloudflare/vitest-pool-workers` 包已更名（`@cloudflare/vitest-plugin`），测试运行时有弃用警告，待后续升级。
- Element Plus 目前全量引入，未做按需加载优化。
- 搜索抓取不翻页：`{{offset}}` 恒 0，只抓 Top-N 一页结果；需要更深召回时调大 `top_n`（上限 100）。
- 响应映射是最小 JSONPath 子集（`.key` / `[n]` / `[*]` / `['key']`），不支持过滤器、递归下降、并集等完整语法；复杂响应结构需先用文件导入兜底或后续换映射库。
- fetch job attempts≥3 即永久 failed：无死信队列、无自动告警，需人工 `fetch/retry` 复活。
- retry/建轮次"先行后消息"两步之间崩溃（或队列 max_retries 耗尽）会让 pending job 无消息可消费、轮次停在 collecting——**已有救回通道**：`POST /api/rounds/:id/fetch/retry` 会把 updated_at 超过 10 分钟的 pending job 视为搁浅并连同 failed job 一起重置重投（正常消费秒级完成，10 分钟未完成即视为搁浅）；系统性异常（如 D1 故障）则由消费者对消息 `retry()` 走队列重投覆盖。残余窗口仅剩"10 分钟超龄判定前"的等待时间。
- collecting 轮次与文件导入互斥（import/start 均 409）：想混合两路数据需等抓取完成后另建轮次。
- LLM 入队只挂在三个钩子时点（结果导入 / 抓取收尾 / 失效 rejudge）：钩子之后才创建或启用的 LLM 配置不会给存量 pending pair 补票（rejudge 会重新入队），需要时请另建轮次。
- Workers AI 本地 dev 限制（见"部署注意（M7）"）：本地开发与走查请用 `openai_compatible` 配置。
- LLM 票暂无 Kappa / 一致率统计：QC 面板双人一致率仍只按双人 initial 判定计算；human_llm 的人机一致率、llm_panel 的双机一致率留待后续版本。
- human_llm 轮次的 pair 只有 1 个人工名额：标注员领取后长期不交会占满该 pair 的人工票（既有"assignment 无过期重派"限制在 hvr=1 下的形态；fallback 不回收已领取但未提交的人工作业；M8 Cron 回收超 24h 领取后此窗口收敛为 24h）。
- 项目全量导出为同步生成：单项目数据量超过 20MB（gzip 前）返回 413 `export_too_large`；异步导出（R2 暂存 + 下载链接）列入后续版本。

## License

本项目以 **GNU Affero General Public License v3.0（AGPL-3.0）** 发布，全文见 [LICENSE](LICENSE)。Copyright (c) 2026 QueryJudge contributors。

本项目同时提供商业双许可：如果你希望在不适用 AGPL-3.0 条款的场景（如闭源商业产品）中使用本项目，请联系项目维护者获取商业授权。贡献者协议见 [CONTRIBUTING.md](CONTRIBUTING.md)。
