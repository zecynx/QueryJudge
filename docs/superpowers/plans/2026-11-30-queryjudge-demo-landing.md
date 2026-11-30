# QueryJudge 演示实例与公开主页实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 QueryJudge（原 RelevanceEvaluation）部署为带公开主页、种子演示数据、可交互演示账号与每日自动重置的 Cloudflare 在线实例。

**Architecture:** 全部演示逻辑收在 worker 的 `src/demo/`（种子/重置）+ 一个写守卫中间件 + 两个公开端点，由 `DEMO_MODE`（`[env.demo]` 环境块）总开关；前端新增公开落地页路由 `/`，设计变量落地到 tokens.css，应用内只做轻打磨。种子数据通过调用现有领域函数（persistQueryResults / detectReuse / resolvePairVotes / finalizePair）生成，保证与真实业务语义一致。

**Tech Stack:** Cloudflare Workers + D1 (Drizzle) + KV + Queues + Cron；Vue 3 + Element Plus + Pinia + vue-i18n；cloudflare vitest 池。

**Spec:** `docs/superpowers/specs/2026-11-30-demo-landing-design.md`

## Global Constraints

- 产品名 **QueryJudge**；GitHub 链接 `https://github.com/zecynx/queryjudge`；改名只动用户可见标识（产品名/资源名/演示邮箱），内部代码标识（package 名、cookie 名 `re_session`、CSS 类）不动。
- 演示账号：`demo@queryjudge.dev` / `demo2026`；memberships 为 tenant 级 `project_manager` + `rater` + `arbitrator`，**禁止给 `tenant_admin`**。
- 所有种子行使用固定 ID（`demo-` 前缀，常量集中在 `src/demo/constants.ts`）；seed 幂等（先清后灌）。
- 所有演示逻辑在 `env.DEMO_MODE !== "true"` 时不注册/不执行/不拦截——自部署默认实例零影响。
- 重置 Cron：`17 3 * * *`（UTC）；既有的每小时 recovery cron（`7 * * * *`）行为不变。
- 判分 4 级制（grades 0–3）；文案中文优先，落地页文案进 `zh-CN.ts` 的 `page.landing.*`。
- 测试：worker 用 cloudflare vitest 池（`pnpm --filter worker test`），前端 `pnpm --filter web test` 与 `pnpm --filter web build` 必须通过。
- D1 写入分批（每批 ≤50 条语句），单请求内完成 seed。

## Review Focus

1. `DEMO_MODE` 未设置时：`/api/demo/*` 返回 404、cron 不触发重置、写守卫不拦截——由 Task 4/5 的测试钉死。
2. 重置幂等与脏数据清除：连续两次 reset 后各表行数一致；访客在演示租户建的项目被清除——Task 4 测试。
3. 种子数据指标一致性：五桶覆盖率之和 = `graded_pairs`；每 (project, query, product) 至多一条 active 金标；轮次 2 复用 pair 的指纹与 active 标签一致——Task 3 测试。
4. 演示账号越权：`DELETE/PATCH /api/projects/:id` → 403 `demo_guarded`；成员管理端点 → 403 `forbidden`（角色兜底）——Task 5 测试。
5. 未登录访问 `/` 看到主页、访问 `/projects` 仍跳登录；已登录访问 `/` 看到「进入控制台」——Task 7 路由测试。

---

### Task 1: 演示基础设施 — Env、开关、状态端点

**Files:**
- Modify: `packages/worker/src/env.ts`（Env 增加两个可选字段）
- Create: `packages/worker/src/demo/gate.ts`
- Create: `packages/worker/src/routes/demo.ts`
- Modify: `packages/worker/src/index.ts`（挂载 demo 路由）
- Test: `packages/worker/test/demo-status.test.ts`

**Interfaces:**
- Consumes: 现有 `Env`、`AppEnv`、Hono app 结构（`src/index.ts`）。
- Produces:
  - `Env` 新增 `DEMO_MODE?: string`、`DEMO_RESET_TOKEN?: string`（均为可选，注释说明用途）。
  - `isDemoMode(env: Env): boolean` —— `env.DEMO_MODE === "true"`。
  - `GET /api/demo/status`（公开，无需登录）→ DEMO_MODE 开：`{ demo: true, resetCron: "17 3 * * *" }`；关：`{ demo: false }`。

- [ ] **Step 1: 写失败测试**

`test/demo-status.test.ts`，参照 `test/bootstrap.test.ts` 的 `app.request(path, init, env)` 模式：

```ts
it("returns demo:false when DEMO_MODE is unset", async () => {
  const res = await app.request("http://example.com/api/demo/status", {}, env as Env);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ demo: false });
});

it("returns demo:true with resetCron when DEMO_MODE=true", async () => {
  const res = await app.request(
    "http://example.com/api/demo/status",
    {},
    { ...env, DEMO_MODE: "true" } as Env,
  );
  expect(await res.json()).toEqual({ demo: true, resetCron: "17 3 * * *" });
});
```

- [ ] **Step 2: 跑测试确认 404**

Run: `pnpm --filter worker test -- demo-status`
Expected: FAIL（404，路由不存在）

- [ ] **Step 3: 实现**

- `env.ts`：`DEMO_MODE?: string`（注释：`[env.demo]` 设置；演示逻辑总开关）、`DEMO_RESET_TOKEN?: string`（注释：手动重置端点的 Bearer secret）。
- `src/demo/gate.ts`：`export const DEMO_RESET_CRON = "17 3 * * *";` 与 `export function isDemoMode(env: Env): boolean`。
- `src/routes/demo.ts`：Hono 子应用，仅 `GET /status`，按 `isDemoMode` 返回两种响应。
- `src/index.ts`：`app.route("/api/demo", demoRoutes);`（公开，挂在 `requireAuth` 之外）。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter worker test -- demo-status`
Expected: 2 PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/env.ts packages/worker/src/demo/gate.ts packages/worker/src/routes/demo.ts packages/worker/src/index.ts packages/worker/test/demo-status.test.ts
git commit -m "feat(worker): add demo mode gate and public demo status endpoint"
```

---

### Task 2: 种子基础数据（租户/用户/项目/查询/商品）

**Files:**
- Create: `packages/worker/src/demo/constants.ts`
- Create: `packages/worker/src/demo/fixtures.ts`（查询/商品语料）
- Create: `packages/worker/src/demo/seed-base.ts`
- Test: `packages/worker/test/demo-seed-base.test.ts`

**Interfaces:**
- Consumes: `hashPassword`（`src/auth/crypto.ts`）、`queryHash` / `productFingerprint`（`src/judging/fingerprint.ts`）、schema 各表。
- Produces（后续任务依赖的确切名字）:
  - `constants.ts`：`DEMO_TENANT_ID = "demo-tenant"`、`DEMO_PROJECT_ID = "demo-project"`、`DEMO_USER_ID = "demo-user"`、`DEMO_RATER_IDS = ["demo-rater-1","demo-rater-2","demo-rater-3"]`、`DEMO_ARBITRATOR_ID = "demo-arbitrator"`、`DEMO_LLM_CONFIG_ID = "demo-llm-config"`、`DEMO_EMAIL = "demo@queryjudge.dev"`、`DEMO_PASSWORD = "demo2026"`。
  - `fixtures.ts`：`DEMO_QUERIES: Array<{ text: string; category: string; queryType: string; frequency: number }>`（≥24 条中文电商查询，覆盖 ≥4 类目）；`DEMO_PRODUCTS: Array<{ productId: string; title: string; category: string; price: string; attrs: Record<string,string> }>`（≥40 个）。
  - `seed-base.ts`：`wipeDemoTenant(db: DrizzleDb): Promise<void>`（按 FK 安全顺序删除演示租户全部业务行）；`seedDemoBase(db: DrizzleDb): Promise<void>`（先 wipe 再插入基础数据）。

`seedDemoBase` 插入内容：
- `setupState` sentinel `"bootstrap"`（关闭公开注册）、tenants（`演示租户`）、users（演示账号，真实 `hashPassword(DEMO_PASSWORD)`；3 假标注员 + 1 假仲裁员，`passwordHash: "demo-no-login"`——永不可登录，verify 必然失败）。
- memberships：演示账号 3 条 tenant 级（project_manager / rater / arbitrator）；假用户各 1 条（rater 或 arbitrator）。
- projects：`电商搜索相关性测评（演示）`，`gradingConfig: '{"levels":4}'`，fingerprintFields 用默认四字段。
- queries：fixtures 全量，`hash = queryHash(text)`。
- `rater_qualifications`：演示账号 + 3 假标注员在项目内 qualified。

- [ ] **Step 1: 写失败测试**

```ts
it("seeds base data idempotently", async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const db = createDb(env as Env);
  await seedDemoBase(db);
  await seedDemoBase(db); // 幂等：先清后灌
  const demoUser = await db.select().from(users).where(eq(users.id, DEMO_USER_ID));
  expect(demoUser).toHaveLength(1);
  expect(demoUser[0].email).toBe("demo@queryjudge.dev");
  const roles = (await db.select().from(memberships).where(eq(memberships.userId, DEMO_USER_ID))).map(r => r.role).sort();
  expect(roles).toEqual(["arbitrator", "project_manager", "rater"]);
  expect(roles).not.toContain("tenant_admin");
  expect(await db.select().from(queries)).toHaveLength(DEMO_QUERIES.length);
  // 注册已关闭
  const res = await app.request("http://example.com/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "x@x.com", name: "x", password: "password123" }) }, env as Env);
  expect(res.status).toBe(403);
});

it("demo account can log in via the real login endpoint", async () => {
  const db = createDb(env as Env);
  await seedDemoBase(db);
  const res = await app.request("http://example.com/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }) }, env as Env);
  expect(res.status).toBe(200);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter worker test -- demo-seed-base`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现**

`wipeDemoTenant` 按依赖序删除（每步 `db.delete(...).where(...)`，项目域表用 `inArray(projectId, 演示项目ids)` 或先查出 id 集）：resample_records → llm_calibration_items → llm_calibration_runs → llm_jobs → fetch_jobs → golden_results → golden_tasks → judgments → arbitrations → assignments → pairs → product_snapshots → eval_rounds → gold_labels → queries → search_sources → llm_configs → rater_qualifications → audit_logs → memberships → users → projects → tenants（`eq(tenantId, DEMO_TENANT_ID)` 或对应 projectId 集）。注意 judgments/assignments 需经 pairs 子查询限定范围。

`seedDemoBase` 用 `db.batch` 分批插入（每批 ≤50 语句）。fixtures 语料要求：查询覆盖数码/家电/服饰/美妆，含 product_seek 等 query_type 与频次；商品标题真实感（品牌可虚构）、价格字符串、attrs 2–4 个键。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter worker test -- demo-seed-base`
Expected: 2 PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/demo/ packages/worker/test/demo-seed-base.test.ts
git commit -m "feat(worker): add demo seed base data (tenant, users, project, queries)"
```

---

### Task 3: 种子轮次数据（3 轮 + LLM 配置 + 校准）

**Files:**
- Create: `packages/worker/src/demo/seed-rounds.ts`
- Create: `packages/worker/src/demo/seed.ts`（编排入口）
- Test: `packages/worker/test/demo-seed-rounds.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `seedDemoBase`/fixtures/constants；`persistQueryResults`（`src/judging/persist-pairs.ts`）、`detectReuse`（`src/judging/reuse.ts`）、`resolvePairVotes`（`src/judging/votes.ts`）、`finalizePair`（`src/judging/finalize.ts`）、`productFingerprint`。
- Produces:
  - `seedDemoRounds(db: DrizzleDb): Promise<void>` —— 在 base 之上建 3 个轮次。
  - `seed.ts`：`seedDemoData(db: DrizzleDb): Promise<void>` = `seedDemoBase` + `seedDemoRounds`（Task 4 的重置端点只调它）。

`seedDemoRounds` 语义（判分分布/理由文本由实现者编写，要求真实感中文）：

1. **轮次 1**（`demo-round-1`，name「第 1 轮 · 基线双评」，status 最终 `done`）：~24 条查询 × 5 商品 = ~120 pair（rank 1–5）。每 pair：2 条 assignments（假标注员 A/B，kind initial、seq 1/2、status submitted）+ 2 条 judgments（source human，低分带理由）。~85% 对两票一致 → 调 `resolvePairVotes` 定稿；~15% 不一致 → pair 置 arbitration，按 `src/routes/arbitration.ts:270-299` 的写集（insert arbitrations + insert judgment source='arbitration' + `finalizePair(db, pairId, grade, "arbitration")`）终裁。判分分布以 2/3 为主、含 0/1。
2. **黄金题库**：从轮次 1 已完结 pair 取 ~20 条写 golden_tasks（grade 取 active 金标，rationale 真实理由）。
3. **LLM 配置**：`demo-llm-config`，provider `openai_compatible`，endpoint `https://demo.invalid/v1`，model `demo-judge-mini`，apiKey null，enabled 1，promptTemplate 用系统默认（留空语义——参照 llm-configs 路由的默认模板常量）。**校准 run**：1 条 `llm_calibration_runs`（status done，快照 model/prompt_version/prompt_template）+ 每条 active 黄金题一条 items（status done，llmGrade/correct/reason 填好，accuracy ~0.8）。
4. **轮次 2**（`demo-round-2`，「第 2 轮 · 人机协同」，human_llm，最终 `done`）：商品集与轮次 1 重叠 ~60%（同 productId、同字段 → 指纹一致）。config JSON 形状参照 `src/routes/rounds.ts` 建轮次路由写入的 judging 配置（`{"judging":{"mode":"human_llm","llm_config_ids":["demo-llm-config"]}}`——以路由实际写入形状为准）。先 `persistQueryResults` 落快照/pair，再 `detectReuse(db, "demo-round-2")` 让重叠 pair 自动复用；其余 pair：1 条 source='llm' 判断（judgeId null、llmConfigId 指向配置）+ 1 条假标注员 human 判断 + 对应 llm_jobs 行（status success，快照 model/prompt_version/prompt_template），然后 `resolvePairVotes`；分歧对走仲裁写集。round 2 的复用 pair 必须满足 `reuse_flag=1` 且产生 source='reused' 判断。
5. **轮次 3**（`demo-round-3`，「第 3 轮 · 进行中」，status `rating`）：~16 查询 × 5 = ~80 pair。~1/3 已双评定稿（同轮次 1 一致路径），~1/3 各有一条已提交人票（assignment submitted + judgment，pair rating），~1/3 完全 pending（无 assignment）——保证演示账号领题必有任务。

- [ ] **Step 1: 写失败测试**

```ts
it("seeds three rounds with consistent metrics semantics", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db);
  // 轮次状态
  const rounds = await db.select().from(evalRounds).orderBy(asc(evalRounds.id));
  expect(rounds.map(r => r.status)).toEqual(["done", "done", "rating"]);
  // active 金标每键唯一
  const labels = await db.select().from(goldLabels).where(eq(goldLabels.active, 1));
  const keys = labels.map(l => `${l.queryId}:${l.productId}`);
  expect(new Set(keys).size).toBe(keys.length);
  // 轮次 1 覆盖率：reused+human_agreed+arbitration = finalized pair 数（直接按 finalize 来源统计）
  // 轮次 2：存在 reuse_flag=1 且带 source='reused' 判断的 pair；存在 source='human_llm' 的金标
  const r2Reused = await db.select().from(pairs).where(and(eq(pairs.roundId, "demo-round-2"), eq(pairs.reuseFlag, 1)));
  expect(r2Reused.length).toBeGreaterThan(0);
  // 复用 pair 指纹与 active 金标一致
  for (const p of r2Reused) {
    const snap = await db.select().from(productSnapshots).where(eq(productSnapshots.id, p.snapshotId));
    const label = labels.find(l => l.queryId === p.queryId && l.productId === p.productId);
    expect(label?.fingerprint).toBe(snap[0].fingerprint);
  }
  // 校准 run 完成且有明细
  const runs = await db.select().from(llmCalibrationRuns);
  expect(runs[0].status).toBe("done");
  expect((await db.select().from(llmCalibrationItems)).length).toBeGreaterThan(0);
});

it("round 3 has claimable pending pairs for the demo account", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db);
  const pending = await db.select().from(pairs).where(and(eq(pairs.roundId, "demo-round-3"), eq(pairs.status, "pending")));
  expect(pending.length).toBeGreaterThanOrEqual(20);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter worker test -- demo-seed-rounds`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `seed-rounds.ts` 与 `seed.ts`**

按上面 1–5 的语义。所有 pair/快照经 `persistQueryResults` 落地（与文件导入同路径），判分汇合只走 `resolvePairVotes` / `finalizePair`，不手写金标行。分批插入。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter worker test -- demo-seed-rounds`
Expected: 2 PASS

- [ ] **Step 5: 跑全部 worker 测试确认无回归**

Run: `pnpm --filter worker test`
Expected: 全 PASS

- [ ] **Step 6: Commit**

```bash
git add packages/worker/src/demo/ packages/worker/test/demo-seed-rounds.test.ts
git commit -m "feat(worker): seed demo rounds with real judging semantics"
```

---

### Task 4: 重置端点 + Cron 分发

**Files:**
- Modify: `packages/worker/src/routes/demo.ts`（加 POST /reset）
- Modify: `packages/worker/src/index.ts`（scheduled 按 event.cron 分发）
- Modify: `packages/worker/wrangler.toml`（crons 加 `17 3 * * *`）
- Test: `packages/worker/test/demo-reset.test.ts`

**Interfaces:**
- Consumes: `seedDemoData`（Task 3）、`isDemoMode` / `DEMO_RESET_CRON`（Task 1）、`runHourlyRecovery`（既有）。
- Produces:
  - `POST /api/demo/reset`：DEMO_MODE 关 → 404 `{ error: "not_found" }`；未配置 `DEMO_RESET_TOKEN` → 503 `{ error: "demo_reset_not_configured" }`；`Authorization: Bearer <token>` 不符 → 401 `{ error: "unauthorized" }`；成功 → 200 `{ ok: true }`。
  - scheduled handler：`event.cron === "7 * * * *"` → `runHourlyRecovery`；`event.cron === DEMO_RESET_CRON` 且 demo → `seedDemoData`；均 `ctx.waitUntil`。

- [ ] **Step 1: 写失败测试**

```ts
it("404 when DEMO_MODE off; 503 without token; 401 with wrong token", async () => { /* 三种 env 各断言状态码 */ });
it("reset reseeds and wipes visitor-created data", async () => {
  const demoEnv = { ...env, DEMO_MODE: "true", DEMO_RESET_TOKEN: "t" } as Env;
  // 先 seed，再以一个 PM 身份建一个访客项目，然后 reset
  // 断言：访客项目消失、演示项目存在、两次 reset 后 users/projects 行数一致
});
it("daily cron triggers reseed only in demo mode", async () => {
  // 直接调用 worker 默认导出的 scheduled({ cron: "17 3 * * *" }, env, ctx)
  // demo env：users 表被重灌；非 demo env：表不变
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter worker test -- demo-reset`
Expected: FAIL

- [ ] **Step 3: 实现**

`routes/demo.ts` 加 `POST /reset`（按 Interfaces 的状态码顺序短路）；`index.ts` 的 `scheduled` 改为接 `event`，按 `event.cron` 分发（未知 cron 忽略）；`wrangler.toml` `[triggers] crons = ["7 * * * *", "17 3 * * *"]`。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter worker test -- demo-reset`
Expected: 3 PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/routes/demo.ts packages/worker/src/index.ts packages/worker/wrangler.toml packages/worker/test/demo-reset.test.ts
git commit -m "feat(worker): add demo reset endpoint and daily reseed cron"
```

---

### Task 5: 演示写守卫

**Files:**
- Create: `packages/worker/src/middleware/demo-guard.ts`
- Modify: `packages/worker/src/routes/projects.ts`（DELETE /:id、PATCH /:id 挂守卫）
- Modify: `packages/worker/src/routes/search-sources.ts`（DELETE /:sid 挂守卫）
- Modify: `packages/worker/src/routes/llm-configs.ts`（DELETE /:cid 挂守卫）
- Test: `packages/worker/test/demo-guard.test.ts`

**Interfaces:**
- Consumes: `isDemoMode`、`DEMO_USER_ID`（Task 1/2）、`c.get("session")`（requireAuth 之后）。
- Produces: `demoGuard` —— Hono 中间件；`isDemoMode(c.env) && c.get("session")?.userId === DEMO_USER_ID` 时返回 403 `{ error: "demo_guarded" }`，否则放行。挂在指定端点的 `requireRole(...)` 之后。

- [ ] **Step 1: 写失败测试**

```ts
it("blocks destructive endpoints for the demo user in demo mode", async () => {
  // seed + 演示账号登录拿 cookie（参照既有测试的登录辅助）
  // DELETE /api/projects/demo-project → 403 { error: "demo_guarded" }
  // PATCH /api/projects/demo-project → 403
  // GET /api/projects/demo-project → 200（读不拦截）
  // POST /api/projects（建项目）→ 200（评测流程不拦截）
});
it("does not block when DEMO_MODE is off", async () => { /* 同请求非 demo env → 非 403 demo_guarded */ });
it("members management stays 403 via role gate", async () => { /* GET /api/members 用演示账号 → 403 forbidden */ });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter worker test -- demo-guard`
Expected: FAIL（删除返回 204/200 而非 403）

- [ ] **Step 3: 实现 `demo-guard.ts` 并挂到 4 个端点**

- [ ] **Step 4: 跑测试确认通过 + 全量回归**

Run: `pnpm --filter worker test`
Expected: 全 PASS

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/middleware/demo-guard.ts packages/worker/src/routes/ packages/worker/test/demo-guard.test.ts
git commit -m "feat(worker): guard destructive endpoints from the demo account"
```

---

### Task 6: 设计变量 + 登录页 + 布局 + 判分按钮

**Files:**
- Create: `packages/web/src/styles/tokens.css`
- Create: `packages/web/src/demo.ts`（前端演示常量）
- Create: `packages/web/src/composables/useDemoStatus.ts`
- Modify: `packages/web/src/main.ts`（引入 tokens.css）
- Modify: `packages/web/src/pages/LoginPage.vue`（分栏布局）
- Modify: `packages/web/src/components/AppLayout.vue`（打磨 + 演示横幅）
- Modify: `packages/web/src/components/GradingPanel.vue`（判分按钮刻度色）
- Modify: `packages/web/src/locales/zh-CN.ts`（brand 改 QueryJudge、横幅与登录页文案）
- Test: `packages/web/src/composables/useDemoStatus.test.ts`

**Interfaces:**
- Consumes: `GET /api/demo/status`（Task 1）、`api` client、`GradingPanel` 现有 props（不改接口）。
- Produces:
  - tokens.css：`:root` 变量 `--paper:#FBFBF9; --ink:#1A1D21; --ink-soft:#5C6470; --line:#E3E4DE; --grade-0:#9AA3AE; --grade-1:#C98F2E; --grade-2:#2F8F83; --grade-3:#1E7A4C;`，以及 `--el-color-primary` 系列映射到 `--grade-3` 系（含 hover/light 变体）。
  - `src/demo.ts`：`DEMO_EMAIL = "demo@queryjudge.dev"`、`DEMO_PASSWORD = "demo2026"`、`GITHUB_URL = "https://github.com/zecynx/queryjudge"`。
  - `useDemoStatus(): { demo: Ref<boolean>, loaded: Ref<boolean> }`——模块级缓存，首次调用拉取 `/api/demo/status`，失败静默为 `{ demo:false }`。

- [ ] **Step 1: 写失败测试**

```ts
// useDemoStatus.test.ts（happy-dom + vi.stubGlobal fetch）
it("caches the status and defaults to false on error", async () => {
  // fetch 返回 { demo:true } → demo.value === true；再次调用不重复 fetch
  // fetch reject → demo.value === false
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web test`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现**

- tokens.css + main.ts 引入（在 element-plus css 之后）。
- LoginPage：左侧品牌栏（QueryJudge wordmark + 四个刻度色块图形 + 一句定位）右侧既有表单；移动端折叠为上下。
- AppLayout：brand 文案来自 locale；顶部（仅 `demo` 为 true 时）一条横幅「演示实例 · 数据每日 03:17 (UTC) 重置」；间距/字号按 tokens 微调。
- GradingPanel：判分按钮按分值加 `grade-0..3` 修饰类，背景/边框用对应刻度色，选中态实心、未选态描边；键盘 focus 可见。
- zh-CN.ts：`layout.brand` → `"QueryJudge"`；新增 `layout.demoBanner`、`page.login.tagline` 等。

- [ ] **Step 4: 跑测试 + 构建**

Run: `pnpm --filter web test && pnpm --filter web build`
Expected: PASS + 构建成功

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): design tokens, branded login, demo banner, grade-colored buttons"
```

---

### Task 7: 公开主页 + 演示登录

**Files:**
- Create: `packages/web/src/pages/LandingPage.vue`
- Create: `packages/web/src/components/landing/HeroJudge.vue`（hero 交互判分卡）
- Modify: `packages/web/src/router.ts`（`/` 公开）
- Modify: `packages/web/src/router.test.ts`（守卫用例更新）
- Modify: `packages/web/src/locales/zh-CN.ts`（`page.landing.*`）

**Interfaces:**
- Consumes: `useDemoStatus`、`DEMO_EMAIL/DEMO_PASSWORD/GITHUB_URL`（Task 6）、`useAuthStore`。
- Produces:
  - 路由 `{ path: "/", component: LandingPage }` 在 AppLayout 之外；`requireAuthGuard` 放行 `/`。
  - LandingPage 区块（自上而下）：导航（wordmark / GitHub / 进入演示）→ hero（定位语 + HeroJudge）→ 工作流程 5 步 → 特性清单（hairline 双列，8 条，取自 README 特性矩阵）→ 指标样例（静态 NDCG@5/10/20 + 五桶覆盖条，数据写死但取自种子真实口径）→ 部署/开源（Cloudflare 原生 · AGPL-3.0 · 5 条命令）→ 页脚（GitHub / License / 数据每日重置说明）。
  - HeroJudge：静态 fixture（查询「无线蓝牙耳机」+ 一个商品）；访客点 0–3 → 展示「你的票」与一张预设盲票汇合的结果（一致→定稿 / 分歧→仲裁）与一句 NDCG 解释；可重玩。纯前端，无 API。
  - 「进入演示」：`auth.login(DEMO_EMAIL, DEMO_PASSWORD)` → `/projects`；已登录用户按钮文案为「进入控制台」。登录失败显示错误并给 GitHub 链接。

- [ ] **Step 1: 更新路由测试（先失败）**

`router.test.ts` 现有用例基于 `/` redirect `/projects`，更新为：`/` 未登录可访问（不重定向）；`/projects` 未登录 → `/login`；已登录访问 `/` → 允许停留。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web test`
Expected: FAIL

- [ ] **Step 3: 实现 LandingPage / HeroJudge / 路由 / 文案**

视觉遵循 spec G 节：纸墨底 + 判分刻度色为唯一饱和色、IBM Plex Mono 仅用于数据时刻（CDN 拉丁子集）、左对齐 1080px、无滚动淡入、无卡片套件。文案中文，实现者撰写但须含：定位语「搜索质量，从一次性项目变成每天的回归」、演示账号说明「演示数据每日重置」。

- [ ] **Step 4: 跑测试 + 构建**

Run: `pnpm --filter web test && pnpm --filter web build`
Expected: PASS + 构建成功

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/
git commit -m "feat(web): public landing page with interactive grading hero"
```

---

### Task 8: 部署配置 + 改名 + 文档

**Files:**
- Modify: `packages/worker/wrangler.toml`（name → `queryjudge`；d1 `database_name` → `queryjudge`；新增 `[env.demo]` 完整块）
- Modify: `.github/workflows/ci.yml`（deploy 步骤 → `wrangler deploy --env demo`）
- Modify: `README.md`（标题/产品名 QueryJudge、新增「在线演示」章节）
- Modify: `CHANGELOG.md`（新增条目）
- Modify: `packages/web/index.html`（title → QueryJudge）

**Interfaces:**
- Consumes: Task 1–7 全部。
- Produces:
  - `[env.demo]`：`name = "queryjudge"`、`vars = { DEMO_MODE = "true" }`，完整重复声明 d1/kv/queues/ai/assets 绑定（wrangler 命名环境不继承绑定）；顶层无 `DEMO_MODE`。
  - README「在线演示」章节：地址 `https://queryjudge.<账号子域>.workers.dev`（部署后回填实际值，先留占位并标注）、演示账号 `demo@queryjudge.dev` / `demo2026`、每日 03:17 UTC 重置说明、自部署者「默认部署无演示逻辑」说明。

- [ ] **Step 1: 修改 wrangler.toml 与 CI**

顶层 `name = "queryjudge"`；`[[d1_databases]] database_name = "queryjudge"`（id 占位留待部署回填）；追加 `[env.demo]` 块（绑定全量重复 + DEMO_MODE）。ci.yml deploy 命令加 `--env demo`。

- [ ] **Step 2: 验证配置可被 wrangler 解析**

Run: `pnpm --filter worker exec wrangler deploy --env demo --dry-run`
Expected: 成功输出（不真正部署；绑定占位 id 在 dry-run 下可过——若报 id 非法则先填全零 UUID 占位并在 Task 9 回填）

- [ ] **Step 3: README / CHANGELOG / index.html 改名与演示章节**

README 标题改 `QueryJudge · 搜索相关性测评系统`，正文产品名替换，新增「在线演示」章节（放在快速开始之前）；CHANGELOG 加 `Unreleased` 条目（演示实例、公开主页、写守卫、每日重置）。

- [ ] **Step 4: 全量验证**

Run: `pnpm -r test && pnpm --filter web build`
Expected: 全 PASS + 构建成功

- [ ] **Step 5: Commit**

```bash
git add packages/worker/wrangler.toml .github/workflows/ci.yml README.md CHANGELOG.md packages/web/index.html
git commit -m "chore: rename to QueryJudge, add demo env deploy config and docs"
```

---

### Task 9: 上线执行（需用户配合的手动运行手册）

> 本任务含交互式登录，由用户与执行者共同完成；每步都有验证命令。

- [ ] **Step 1: 登录** — 用户终端跑 `pnpm --filter worker exec wrangler login`（浏览器授权）。验证：`wrangler whoami` 显示账号。
- [ ] **Step 2: 建资源** — `wrangler d1 create queryjudge`、`wrangler kv namespace create SESSIONS`、`wrangler queues create search-fetch`、`wrangler queues create llm-annotate`；把 id 回填 wrangler.toml 顶层与 `[env.demo]`（两处一致）。
- [ ] **Step 3: 配密钥** — `openssl rand -hex 32` 生成 CREDENTIAL_KEY 与 DEMO_RESET_TOKEN，`wrangler secret put <NAME> --env demo`（CREDENTIAL_KEY 同时放顶层供自部署文档一致性——可选）。
- [ ] **Step 4: 迁移 + 部署** — `wrangler d1 migrations apply DB --remote --env demo` → `pnpm --filter web build` → `wrangler deploy --env demo`。验证：`curl https://queryjudge.<子域>.workers.dev/api/health` 返回 `{ok:true}`。
- [ ] **Step 5: 首次灌库** — `curl -X POST -H "Authorization: Bearer <DEMO_RESET_TOKEN>" .../api/demo/reset` → `{ok:true}`。验证：`/api/demo/status` 返回 `{demo:true}`。
- [ ] **Step 6: 走查清单** — 主页各区块渲染 → HeroJudge 可交互 → 「进入演示」一键登录 → 标注台领到题并提交 → 轮次 1/2 详情报表与对比 → LLM 配置页与校准明细 → 删项目按钮被 403（demo_guarded）→ README 回填实际域名。
- [ ] **Step 7: 推送 GitHub** — 用户确认后 `git remote add origin https://github.com/zecynx/queryjudge.git` 并 push（含 tag 触发 CI 的说明）。

---

## Self-Review 记录

- **Spec 覆盖**：spec A–I 节 ↔ Task 1(A/E)、2–3(C)、4(D)、5(B2)、6–7(F/G/H)、8(I 配置部分)、9(I 执行部分)。B（账号角色）落在 Task 2 测试断言。无缺口。
- **类型一致**：`seedDemoData` / `isDemoMode` / `DEMO_RESET_CRON` / `demoGuard` / `useDemoStatus` / `DEMO_*` 常量在产出与消费任务间名字一致。
- **比例**：计划 ≈ spec 的 1.2 倍，代码块只含测试断言与固定值，无实现体转录。
