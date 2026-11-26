# 搜索相关性测评系统

面向搜索/推荐团队的多租户相关性标注与评测平台。M1 交付系统骨架：Monorepo、D1 数据模型、自建认证（首个用户引导 + 邀请制）、租户/项目/成员管理，以及一条 tag 触发的 Cloudflare 部署流水线。M2 交付判定闭环：查询/结果导入、轮次生命周期、双人盲评、分歧仲裁与黄金标签版本化。M3 交付增量复用：黄金标签指纹复用、失效确认队列与复用率统计。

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

## M2 功能清单

- **查询导入**：`POST /api/projects/:id/queries/import`，CSV / JSONL 粘贴或上传（≤5MB）；行按规范化文本哈希去重（库内 + 文件内），返回导入/重复/跳过计数
- **结果导入**：`POST /api/rounds/:id/import-results`（仅 draft 轮次），按 `query` 文本哈希匹配查询库；同轮次内商品快照与 (query, product_id) 比对对幂等去重；未匹配查询与无效行返回计数与样例
- **轮次生命周期**：draft → rating → done；`POST /api/rounds/:id/start`（需已导入比对对）；全部比对对 resolved 后自动完结；`GET /api/rounds/:id/progress` 返回各状态计数与完成百分比
- **双人盲评派发**：`GET /api/projects/:id/tasks/next` 原子领取（条件 INSERT 保证每对最多两人、seq 无竞争），判分 0–3 校验；低分（<2）理由必填（前后端双重校验）
- **分歧仲裁**：两人判分不一致进入仲裁；`GET /api/projects/:id/arbitration/next` 盲仲裁（A/B 匿名且每次随机排序，不含任何判官标识，且不能仲裁自己判过的对）；`POST /api/arbitration/:pairId/submit` 理由必填，覆盖两人原判定并写审计
- **黄金标签版本化**：`finalizePair` 以 D1 batch 原子落库——首写 version=1/active=1，再裁决时旧行置 active=0 并挂 superseded_by，新行 version+1；部分唯一索引保证每 (project, query, product) 至多一条 active 标签
- **标注台** `/tasks`：query + 商品卡 + 0–3 快捷键判分 + 低分必填理由，提交自动领取下一题
- **仲裁台** `/arbitration`：query + 商品卡 + 双方匿名判定 A/B 对比卡 + 裁决判分 + 理由必填，提交自动领取下一案
- **轮次详情** `/rounds/:id`：状态徽标、进度条与各状态计数、draft 时的启动按钮（也是取消向导遗留 draft 轮次的唯一启动入口）、"去标注 / 去仲裁"快捷入口

### 导入格式说明

查询导入（每行一条查询）：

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

## M3 功能清单

- **标签复用检测**：结果导入时按 (query, product) 匹配项目的 active 黄金标签——标签指纹与本轮快照指纹一致即自动复用：pair 就地 finalized（`reuse_flag=1`）并写入 `source='reused'` 判定（理由「复用自第 N 版标签」）。复用是引用而非再裁决，不产生新黄金标签版本，原 active 标签保持不动
- **失效检测**：指纹不一致（或 M3 之前的旧标签无指纹，保守处理）的 pair 进入失效确认队列（`invalidated`），暂存旧判分与旧指纹（`prev_grade` / `prev_fingerprint`）；`POST /api/rounds/:id/start` 在队列未清空时返回 409 `unresolved_invalidations`，队列必须清空才能启动
- **队列审查**：`GET /api/rounds/:id/invalidations`（tenant_admin / project_manager）返回查询文本、旧判分、当前快照与上一快照、以及按项目指纹字段逐一对比得出的变更字段（`changed_fields`）；上一快照按"同商品同指纹的最近一次历史快照"启发式查找，无历史快照时 `previous_snapshot` 为 null（前端显示"无历史快照"而非逐字段对比）
- **队列处置**：`POST /api/rounds/:id/invalidations/resolve` 批量处理（仅 draft 轮次，否则 409 `round_not_draft`）——`rejudge` 把 pair 放回 pending 走正常双评并清空暂存；`reuse`（豁免）以暂存旧判分就地 finalized（`reuse_flag=1`），写入 `source='reused'` 判定、理由「豁免复用：<理由>」（理由必填，缺理由 400 `reason_required`），同样不产生新标签版本
- **复用率统计**：`GET /api/rounds/:id/progress` 新增 `reuse` 块——`reused`（自动复用 + 豁免）、`fresh_judged`（本轮实际双评完结）、`invalidated_pending`（队列中待确认）
- **前端**：轮次详情页复用统计条（复用 / 新评 / 待确认）与失效确认队列卡片（多选批量处置、展开行逐字段新旧快照对比、变更字段高亮）；创建轮次向导的导入结果展示复用三分类计数，存在失效时引导先处理队列再启动
- **下架语义**：本轮结果中缺席的商品不产生 pair，其历史黄金标签保持不动（下架不触发失效，也不参与本轮统计）

## 已知限制

- 标注任务无过期重派机制，领取后长期未交会一直占用名额。
- 单项目假设：标注台 / 仲裁台默认使用租户的第一个项目，暂无项目切换入口（API 已按项目隔离）。
- 提交崩溃楔住：判分提交先原子置 assignment 为 submitted 再写 judgment，两步之间崩溃会使该 pair 永久差一份判定且无法重交，需人工恢复；自动恢复路径列为后续里程碑计划。
- M2 任何登录成员均可领取标注任务（前端按角色隐藏菜单，API 不做 rater 角色门禁）。
- 仲裁 A/B 排序不持久化，同一案件刷新后 A/B 可能换位（盲仲裁的有意设计）。
- 失效队列的上一快照查找是"最近同指纹快照"启发式，跨轮次复用同一商品时以最晚捕获者为准。
- `@cloudflare/vitest-pool-workers` 包已更名（`@cloudflare/vitest-plugin`），测试运行时有弃用警告，待后续升级。
- Element Plus 目前全量引入，未做按需加载优化。

## 目录结构

```
packages/worker    Hono API，wrangler.toml、drizzle/ 迁移、cloudflare vitest 测试
packages/web       Vue 3 SPA，构建产物输出到 packages/web/dist
docs/              设计文档
.github/workflows/ CI（test + build-web + tag 触发的 deploy）
```
