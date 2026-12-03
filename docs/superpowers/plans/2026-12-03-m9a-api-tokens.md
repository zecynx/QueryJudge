# M9a API Token 子系统 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 Worker 增加 API token 认证（Bearer）与管理端点、前端管理页，作为开放 MCP 的认证底座，同时独立惠及 CI 集成。

**Architecture:** `requireAuth` 增加 Bearer 分支（与 session 分支汇合于同一个 `c.set("session", …)`，下游零改动）；token 明文 `qj_`+64hex 只在创建时返回一次，SHA-256 哈希落库；管理端点仅 session 可达（token 不能管理 token）。

**Tech Stack:** Hono + Drizzle ORM + zod v4（worker 现状）；@cloudflare/vitest-pool-workers 测试；Vue 3 + Element Plus + vue-i18n 前端。

**Spec:** [docs/superpowers/specs/2026-12-02-open-mcp-design.md](../specs/2026-12-02-open-mcp-design.md) §5.1、§5.3、§6

## Global Constraints

- Node >= 20、pnpm 10；worker 测试 `pnpm --filter worker test`，单文件 `pnpm --filter worker exec vitest run test/<file>`；web 测试 `pnpm --filter web test`。
- 迁移生成：`pnpm --filter worker exec drizzle-kit generate`（迁移落 `packages/worker/drizzle/`，当前最新 0014，本里程碑产出 0015）。
- **不改动任何既有端点行为**；session 认证路径逐字节不变（既有测试全绿即回归证明）。
- token 明文与哈希：不落日志、不进 URL、不进审计 detail、不出现在任何 GET 响应。
- 提交信息：conventional commits 带 scope（如 `feat(worker): …` / `feat(web): …` / `docs: …`）。
- 前端所有界面字符串走 `packages/web/src/locales/zh-CN.ts` 语言包，无硬编码。

## Review Focus

1. **混合凭证**：请求同时带 session cookie 与 `Authorization: Bearer` → 按 token 身份执行（spec §5.1）。测试在 Task 2。
2. **畸形 Authorization 头**（`Bearer` 无值、非 `qj_` 前缀、 scheme 非 Bearer）→ 401，绝不 500。测试在 Task 2。
3. **token 泄露面**：`GET /api/tokens` 响应与 `token.create`/`token.revoke` 审计 detail 均不含明文与哈希。测试在 Task 3。
4. **`last_used_at` 节流边界**：为 null（首次使用）必须写；距今 <1 小时不重写；>1 小时重写。测试在 Task 2。
5. **disabled 用户的 token 即刻 401**（与 session 分支同一 users.active 检查）。测试在 Task 2。

---

### Task 1: `api_tokens` 表 + 迁移 0015

**Files:**
- Modify: `packages/worker/src/db/schema.ts`（在 `memberships` 之后追加，auth 域）
- Create: `packages/worker/drizzle/0015_*.sql`（drizzle-kit 生成）
- Test: `packages/worker/test/api-tokens-schema.test.ts`

**Interfaces:**
- Produces（后续任务依赖）:
  ```ts
  export const apiTokens = sqliteTable("api_tokens", {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    userId: text("user_id").notNull().references(() => users.id),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    prefix: text("prefix").notNull(),
    createdAt: createdAt(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp" }),
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
  }, (t) => [
    uniqueIndex("api_tokens_token_hash_unique").on(t.tokenHash),
    index("api_tokens_user_id_idx").on(t.userId),
    index("api_tokens_tenant_id_idx").on(t.tenantId),
  ]);
  ```

- [ ] **Step 1: 写失败测试**

`test/api-tokens-schema.test.ts`：用 drizzle 向 `apiTokens` 插入一行（先插 tenant/user 夹具，仿 `test/helpers.ts` 的 insert 风格），再 select 断言各字段；`lastUsedAt`/`revokedAt` 默认为 null；插入第二条相同 `tokenHash` 的行 → `.rejects.toThrow(/UNIQUE constraint failed/)`。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter worker exec vitest run test/api-tokens-schema.test.ts`
Expected: FAIL（`apiTokens` 未导出 / 表不存在）

- [ ] **Step 3: 实现 schema 并生成迁移**

按 Interfaces 块在 `schema.ts` 追加 `apiTokens`（`createdAt` 复用文件顶部既有的 `createdAt()` helper）；运行 `pnpm --filter worker exec drizzle-kit generate` 生成 0015 迁移；检查生成的 SQL 只含本表（一张 CREATE TABLE + 三条索引），不夹带其他漂移。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter worker exec vitest run test/api-tokens-schema.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/db/schema.ts packages/worker/drizzle packages/worker/test/api-tokens-schema.test.ts
git commit -m "feat(worker): add api_tokens table (migration 0015)"
```

---

### Task 2: `requireAuth` Bearer 分支

**Files:**
- Create: `packages/worker/src/auth/api-token.ts`
- Modify: `packages/worker/src/middleware/auth.ts`（`AuthVariables` + `requireAuth`）
- Test: `packages/worker/test/api-token-auth.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `apiTokens`；`src/auth/crypto.ts` 的 `generateToken()`（32 字节 hex）。
- Produces:
  ```ts
  // src/auth/api-token.ts
  export const API_TOKEN_PREFIX = "qj_";
  export const API_TOKEN_LIMIT = 20; // 每用户有效 token 上限（Task 3 用）
  export function generateApiToken(): { token: string; prefix: string };
  // token = "qj_" + generateToken()（67 字符）；prefix = token.slice(0, 10)
  export function hashApiToken(token: string): Promise<string>; // SHA-256 hex（crypto.subtle）
  ```
  ```ts
  // middleware/auth.ts — AuthVariables 增加：
  authMethod: "session" | "token";
  // requireAuth：Bearer 分支命中时 c.set("session", {userId, tenantId}) 且
  // c.set("authMethod", "token")；session 分支行为不变且 c.set("authMethod", "session")。
  ```

- [ ] **Step 1: 写失败测试**

`test/api-token-auth.test.ts`（夹具：tenant+user+`apiTokens` 行，token 明文用 `generateApiToken()` 生成、哈希落库；用 `SELF.fetch` 打 `/api/auth/me`，仿 `test/auth.test.ts`）：
1. 有效 Bearer → 200，body 与 session 登录一致（`user.roles` 来自 memberships）；
2. 不存在/已吊销（`revokedAt` 非空）→ 401 `{error:"unauthorized"}`；
3. 用户 `status='disabled'` → 401；
4. 畸形头：`"Bearer"`、`"Bearer abc"`（非 qj_ 前缀）、`"Token qj_x"` → 均 401 非 500；
5. **混合凭证**：同一请求带有效 session cookie（属于用户 A）+ 有效 Bearer（属于用户 B）→ 响应身份为 B；
6. 节流：`lastUsedAt=null` 的请求后变为非 null；把 `lastUsedAt` 改为 2 小时前再请求 → 被更新；1 小时内连续两请求 → 第二次不改写（用第一次的值断言相等）；
7. session cookie 路径回归：不带 Bearer 走原逻辑 200。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter worker exec vitest run test/api-token-auth.test.ts`
Expected: FAIL（Bearer 请求 401）

- [ ] **Step 3: 实现**

`api-token.ts` 按 Interfaces 实现（`hashApiToken` 用 `crypto.subtle.digest("SHA-256", …)` 转 hex，与 `generateToken()` 的 hex 风格一致）。
`middleware/auth.ts` 的 `requireAuth` 开头插入 Bearer 分支：取 `authorization` 头，以 `Bearer ` 前缀（scheme 大小写不敏感）提取；无此前缀 → 落入原 session 分支。分支内：非 `qj_` 前缀 401 → `hashApiToken` → 查 `apiTokens`（`tokenHash` 相等且 `revokedAt` 为 null）→ 无行 401 → 与 session 分支**共用** users.active 检查（抽成一个内部小函数或顺序复用，禁止复制出第二份语义漂移的代码）→ 节流更新 `lastUsedAt`（null 或早于 1 小时前才 UPDATE，await）→ `c.set("session", …)` + `c.set("authMethod", "token")`。

- [ ] **Step 4: 运行确认通过 + 回归**

Run: `pnpm --filter worker exec vitest run test/api-token-auth.test.ts test/auth.test.ts`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/auth/api-token.ts packages/worker/src/middleware/auth.ts packages/worker/test/api-token-auth.test.ts
git commit -m "feat(worker): bearer api-token branch in requireAuth"
```

---

### Task 3: token 管理端点（`routes/tokens.ts`）

**Files:**
- Modify: `packages/worker/src/middleware/auth.ts`（新增 `requireSession`）
- Create: `packages/worker/src/routes/tokens.ts`
- Modify: `packages/worker/src/index.ts`（挂载，放在 `app.route("/api/auth", …)` 之后）
- Test: `packages/worker/test/tokens.test.ts`；`packages/worker/test/demo-guard.test.ts` 增补一例

**Interfaces:**
- Consumes: Task 1 `apiTokens`；Task 2 `generateApiToken` / `API_TOKEN_LIMIT` / `authMethod`；`src/audit/log.ts` 的 `auditLog(db, entry)`；`src/middleware/demo-guard.ts` 的 `demoGuard`；`src/middleware/tenant.ts` 的 `tenantScope`。
- Produces:
  ```ts
  // middleware/auth.ts
  export const requireSession = createMiddleware<AppEnv>(…) // authMethod !== "session" → 403 {error:"session_required"}
  ```
  端点（挂载于 `/api/tokens`，全部 `requireAuth + requireSession + tenantScope`）：
  - `POST /` body `{name: string(1..64)}` → 201 `{id, name, prefix, token, createdAt}`；有效 token（`revokedAt` 为 null）≥20 → 409 `{error:"token_limit_reached"}`；挂 `demoGuard`
  - `GET /` → `{tokens: [{id, name, prefix, createdAt, lastUsedAt, revokedAt}]}`（本人，createdAt 降序）；`?all=1` 且 tenant_admin → 全租户（每行附 `userEmail`，join users）
  - `DELETE /:id` → 本人或 tenant_admin；不存在/无权 → 404 `{error:"not_found"}`；已吊销 → 200 幂等；成功 `{ok: true}`
  - 审计：`token.create` / `token.revoke`，entity `"api_token"`，detail 只含 `{name, prefix}`

- [ ] **Step 1: 写失败测试**

`test/tokens.test.ts`（session 夹具仿 `test/auth.test.ts` 注册流程；token 行用 Task 2 helper 造）：
1. POST 创建 → 201，响应含 67 字符 `token`（`qj_` 前缀）与 10 字符 `prefix`；DB 行 `tokenHash` 等于 `hashApiToken(token)`；
2. name 为空/超 64 → 400 `invalid_params`；
3. 建满 20 个有效 token 后再建 → 409 `token_limit_reached`（ revoked 的不计入：吊销一个后可再建）；
4. GET 列表只含本人 token、按 createdAt 降序、**每行无 `token`/`tokenHash` 字段**；rater 带 `?all=1` → 仍只见本人（非 admin 忽略 all）；tenant_admin `?all=1` → 含他人 token 且有 `userEmail`；
5. DELETE 本人 → 200，再 DELETE → 200（幂等）；删他人 token（非 admin）→ 404；admin 删他人 → 200；
6. **Bearer 调管理端点**：用有效 token 调 POST/GET/DELETE → 均 403 `session_required`；
7. 审计：创建/吊销后 `audit_logs` 各有对应行，detail 解析后只含 `name`/`prefix` 两键。

`demo-guard.test.ts` 增补：`DEMO_MODE` 下 demo 账号 POST `/api/tokens` → 403 `demo_guarded`（仿文件内既有用例）。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter worker exec vitest run test/tokens.test.ts`
Expected: FAIL（404）

- [ ] **Step 3: 实现**

`requireSession` 加在 `middleware/auth.ts` 尾部。`routes/tokens.ts` 仿 `routes/members.ts` 结构（`use("*", requireAuth, requireSession, tenantScope)`；zod 用 `@hono/zod-validator`，校验失败包络已是全局 `invalid_params` 风格）；创建时 `generateApiToken()` → 插行（`crypto.randomUUID()`）→ `auditLog` → 201；列表/吊销按 Interfaces；`index.ts` 挂载 `app.route("/api/tokens", tokensRoutes)`。

- [ ] **Step 4: 运行确认通过 + 回归**

Run: `pnpm --filter worker exec vitest run test/tokens.test.ts test/demo-guard.test.ts test/api-token-auth.test.ts`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/middleware/auth.ts packages/worker/src/routes/tokens.ts packages/worker/src/index.ts packages/worker/test/tokens.test.ts packages/worker/test/demo-guard.test.ts
git commit -m "feat(worker): api token management endpoints with audit"
```

---

### Task 4: 前端 token 管理页

**Files:**
- Create: `packages/web/src/pages/ApiTokensPage.vue`
- Modify: `packages/web/src/router.ts`（authed children 内加路由）
- Modify: `packages/web/src/components/AppLayout.vue`（`.header-user` 区加入口）
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/pages/apiTokens.test.ts`

**Interfaces:**
- Consumes: Task 3 的三个端点；`src/api/client.ts` 的 `api<T>(path, options)` 与 `ApiError`。
- Produces: 路由 `/settings/tokens`（无 `meta.roles`，全体登录用户可达）。

- [ ] **Step 1: 写失败测试**

`src/pages/apiTokens.test.ts`（`vi.mock` `../api/client`，仿 `src/pages/deskRetry.test.ts` 的挂载方式）：
1. 列表渲染：mock GET 返回两条 token → 表格出现两行名称与前缀；
2. 创建流程：点创建 → 输入名称提交 → mock POST 返回 `{token: "qj_…"}` → 对话框展示该明文与"只显示一次"警示；
3. 吊销：点吊销 → 确认 → 断言发出 `DELETE /api/tokens/<id>`。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter web exec vitest run src/pages/apiTokens.test.ts`
Expected: FAIL（组件不存在）

- [ ] **Step 3: 实现**

`ApiTokensPage.vue`：Element Plus 表格（名称/前缀/创建时间/最近使用/状态[有效|已吊销]）+ 创建对话框（`el-input` 名称 → 成功后切换为明文展示 + 复制按钮（`navigator.clipboard`）+ `el-alert` "只显示一次"）+ 吊销 `ElMessageBox.confirm` 二次确认；空态与 `ApiError` 提示。`router.ts` 在 authed children（`/settings/projects` 附近）加 `{ path: "settings/tokens", component: ApiTokensPage }`。`AppLayout.vue` 的 `.header-user` 内在用户块前加一个 `el-tooltip` 包裹的钥匙图标链接（`el-icon` + `Key`，点击 `router.push("/settings/tokens")`），不动既有退出登录。`zh-CN.ts` 加 `apiTokens.*` 词条（标题/名称/前缀/创建时间/最近使用/状态/创建/吊销/只显示一次警示/入口 tooltip 等）。

- [ ] **Step 4: 运行确认通过 + 全量回归**

Run: `pnpm --filter web test`
Expected: 全部 PASS（含 `locales/terminology.test.ts` 与 `router.test.ts` 回归）

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/pages/ApiTokensPage.vue packages/web/src/router.ts packages/web/src/components/AppLayout.vue packages/web/src/locales/zh-CN.ts packages/web/src/pages/apiTokens.test.ts
git commit -m "feat(web): api tokens settings page with header entry"
```

---

### Task 5: README「API token」小节

**Files:**
- Modify: `README.md`（「接入指南」内新增小节 + 特性矩阵一行）

- [ ] **Step 1: 写文档**

「接入指南」新增 `### API token`：创建路径（界面右上角钥匙图标 → 创建，明文只显示一次）、权限模型（完全继承所属用户角色；最小权限 = 建专用角色账号）、curl 示例（`curl -H "Authorization: Bearer qj_…" https://<实例>/api/projects`）、吊销途径与 `token_limit_reached` 上限（20）、MCP 预告一句（"MCP server 见后续版本"）。特性矩阵加一行 `| 开放 API token | Bearer 认证继承用户角色，CI/脚本/MCP 的认证底座 |`。

- [ ] **Step 2: 校验**

通读渲染无破表；链接有效。

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: api token section in integration guide"
```

---

## Self-Review 记录

- Spec 覆盖：§5.1 全部（表/明文格式/认证流程/管理端点/上限/审计/demoGuard）→ T1–T3；§5.3 → T4；§6 安全各项 → T1–T3 测试钉死；§7 worker 测试策略 → 各任务测试。文档（README token 部分）→ T5；CHANGELOG 与 MCP 章节归 M9b。
- 类型一致：`apiTokens` / `generateApiToken` / `hashApiToken` / `API_TOKEN_LIMIT` / `requireSession` / `authMethod` 在 T1–T4 间引用一致。
- 比例：5 个任务，每个独立可测可提交。
