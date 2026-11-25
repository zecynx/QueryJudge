#!/usr/bin/env bash
# 生产部署：D1 远程迁移 → 前端构建 → Worker 部署（含前端静态资源）
# 前置：wrangler.toml 已回填真实的 D1 database_id 与 KV namespace id，
#       且已通过 `wrangler secret put MASTER_KEY` 配置主密钥。
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> 应用 D1 远程迁移"
pnpm exec wrangler d1 migrations apply DB --remote

echo "==> 构建前端"
pnpm --filter web build

echo "==> 部署 Worker"
pnpm run deploy

echo "==> 部署完成"
