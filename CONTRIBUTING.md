# Contributing

感谢参与 RelevanceEvaluation！本文档说明开发流程与协作规范。

## 环境准备

- Node.js >= 20（见 `.nvmrc`），pnpm 10
- Cloudflare [wrangler](https://developers.cloudflare.com/workers/wrangler/) CLI（本地开发经 Miniflare 运行 D1/KV/Queues，无需真实 Cloudflare 账号）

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

## 测试与构建

- **提交前必须全绿**：

  ```bash
  pnpm -r test            # 全部测试（worker 为 cloudflare vitest 池，web 为 vitest）
  pnpm --filter web build # 前端构建
  ```

- 本项目按 TDD 开发：新功能/修复先写失败测试，再实现到通过。worker 测试直接跑真实 D1 迁移（`packages/worker/drizzle/`），测试数据经 fixture 隔离。
- CI（`.github/workflows/ci.yml`）对每个 push / PR 运行 `pnpm -r test` 与 `pnpm --filter web build`。

## 数据库迁移

- schema 定义在 `packages/worker/src/db/schema*.ts`；变更后生成新迁移：

  ```bash
  pnpm --filter worker exec drizzle-kit generate
  ```

- 迁移文件（`packages/worker/drizzle/NNNN_*.sql`）必须**幂等可重跑**、只增不毁（纯 CREATE / ALTER ADD，不 DROP 既有列）；生成后本地 `wrangler d1 migrations apply DB --local` 验证，全新空库从 0000 重放也应干净通过。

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
