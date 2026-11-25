# 搜索相关性测评系统

面向搜索/推荐团队的多租户相关性标注与评测平台。M1 交付系统骨架：Monorepo、D1 数据模型、自建认证（首个用户引导 + 邀请制）、租户/项目/成员管理，以及一条 tag 触发的 Cloudflare 部署流水线。

详细设计见 [docs/2026-11-25-search-relevance-evaluation-design.md](docs/2026-11-25-search-relevance-evaluation-design.md)。

## 架构

```
┌────────────────────────── Cloudflare ──────────────────────────┐
│                                                                │
│  Workers (Hono，packages/worker)                               │
│  ├── /api/*        认证 / 项目 / 成员 / setup-status / health  │
│  └── ASSETS        托管 packages/web/dist（Vue 3 SPA）          │
│       │                                                        │
│  D1 (SQLite)  ←── Drizzle ORM，迁移在 packages/worker/drizzle  │
│  KV           ←── session（随机 256-bit token，7 天滑动过期）  │
│                                                                │
└────────────────────────────────────────────────────────────────┘

packages/web（Vue 3 + Vite + Element Plus + vue-i18n）
  构建产物 → packages/web/dist → 由 Worker 静态托管，/api 走同源
```

- 单包全栈部署：前端 `vite build` 产物由 Worker 的 `[assets]` 托管，无独立静态站点。
- 多租户行级隔离：所有业务表带 `tenant_id`，请求经中间件强制注入租户条件（自部署默认单租户）。
- 认证：邮箱 + 密码（argon2id），session 存 KV；首个注册用户自动成为租户管理员，此后公开注册关闭，改为管理员邀请。

## 技术栈与要求

- Node.js >= 20（见 `.nvmrc`），pnpm 10
- Cloudflare Workers + D1 + KV，[wrangler](https://developers.cloudflare.com/workers/wrangler/) CLI

## 本地开发

```bash
pnpm install

# 终端 1：Worker API（Miniflare 本地运行 D1/KV，自动应用 drizzle 迁移）
pnpm --filter worker dev        # http://localhost:8787

# 终端 2：前端开发服务器（/api 代理到 8787）
pnpm --filter web dev           # http://localhost:5173
```

常用命令：

```bash
pnpm -r test                    # 全部测试（worker 为 cloudflare vitest 池）
pnpm --filter web build         # 前端构建到 packages/web/dist
```

## 部署

首次部署需要创建 D1 与 KV 资源并回填 `packages/worker/wrangler.toml` 中的占位 id（当前为 `0000...`），随后配置 secret 并应用迁移：

```bash
# 1. 创建 D1 数据库，并把输出中的 database_id 回填到 wrangler.toml
pnpm --filter worker exec wrangler d1 create relevance-evaluation

# 2. 创建 KV namespace，并把输出中的 id 回填到 wrangler.toml
pnpm --filter worker exec wrangler kv namespace create SESSIONS

# 3. 配置主密钥（用于后续版本敏感凭证的 AES-256-GCM 加密；M1 尚无消费方，为后续版本预留）
pnpm --filter worker exec wrangler secret put MASTER_KEY

# 4. 应用远程迁移
pnpm --filter worker exec wrangler d1 migrations apply DB --remote

# 5. 构建前端并部署 Worker（产物含前端静态资源）
pnpm --filter web build && pnpm --filter worker deploy
```

> 也可以改用 `packages/worker/scripts/deploy.sh` 一步执行第 4–5 步（需先完成 1–3 的资源创建与回填）。

### CI/CD

- push / PR：运行 `pnpm -r test` 与 `pnpm --filter web build`（`.github/workflows/ci.yml`）。
- 推送 `v*` tag：在配置 secrets `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID` 后，自动执行 测试 → 前端构建 → `wrangler deploy`；未配置 secrets 时部署步骤自动跳过。

```bash
git tag v0.1.0 && git push origin v0.1.0
```

## M1 功能清单

- **首个用户引导**：`GET /api/setup/status` 暴露是否待初始化；首个注册用户自动成为租户管理员（tenant_admin），之后公开注册关闭
- **认证**：注册 / 登录 / 登出 / `/api/auth/me`；argon2id 密码哈希；KV session（随机 256-bit token，7 天滑动过期，按小时节流续期）
- **成员管理**：租户管理员邀请成员、邀请时分配角色（tenant_admin / project_manager / rater / arbitrator）、重置成员密码；`GET /api/roles/available`
- **项目管理**：项目 CRUD，写操作按角色门禁（tenant_admin / project_manager）
- **租户隔离**：全部业务表 `tenant_id` 行级隔离，中间件强制注入
- **数据层**：D1 schema（tenants / users / memberships / projects）+ Drizzle ORM，迁移幂等可重跑
- **前端**：Vue 3 + Element Plus；setup / login / 项目 / 成员页面；Pinia 状态管理；vue-i18n 中文优先
- **部署**：tag 触发的部署流水线 + 本 README 的自部署指南

## 已知限制

- `@cloudflare/vitest-pool-workers` 包已更名（`@cloudflare/vitest-plugin`），测试运行时有弃用警告，待后续升级。
- Element Plus 目前全量引入，未做按需加载优化。

## 目录结构

```
packages/worker    Hono API，wrangler.toml、drizzle/ 迁移、cloudflare vitest 测试
packages/web       Vue 3 SPA，构建产物输出到 packages/web/dist
docs/              设计文档
.github/workflows/ CI（test + build-web + tag 触发的 deploy）
```
