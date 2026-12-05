# QueryJudge Demo 级联数据补充实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 demo 种子补两条 AI 级联轮次、双 AI 评分员与校准结论，让 AI 运行台 / 路由报表 / AI roster / 查询集引用开箱即有数据。

**Architecture:** 全部改动收在 `packages/worker/src/demo/`，复用现有 `persistQueryResults`、`detectReuse`、`finalizePair` 写入语义，不新增 API、不改生产逻辑。第 4 轮为 done 基线，第 5 轮为 arbitrating 回归；两轮共用「核心基准集」，但商品不重叠。

**Tech Stack:** Cloudflare Workers + D1 (Drizzle) + Vitest (Cloudflare pool)；种子走 `batchInChunks`。

**Spec:** 本会话已批准的设计 + `docs/superpowers/specs/2026-11-30-demo-landing-design.md` + `docs/superpowers/specs/2026-12-02-llm-cascade-design.md`。

## Global Constraints

- 只改 demo 种子、demo 测试与文档；不改生产接口、前端组件、判定逻辑。
- 所有种子行使用固定 `demo-` 前缀 ID，seed 幂等（wipe 后重灌）。
- 判分 4 级制（0–3）；商品/查询文案为中文电商语料。
- D1 批量写入继续走 `batchInChunks`（每批 50 条语句）。
- 两个 LLM 配置都 enabled、模型不同；校准 run 的 κ/ECE/门禁必须由 seed 内 items 经现有函数计算，不手写假数字。
- 不 seed API token；演示账号仍禁止发 token。
- 测试命令：`pnpm --filter worker test`，前端回归 `pnpm --filter web test` / `pnpm --filter web build`。

## Review Focus

1. **重置幂等/FK 安全**：访客创建过 cascade 轮、仲裁、resample 后，重置仍能清干净并重灌。→ Task 3 跑 `demo-reset`。
2. **待仲裁 pair 的金标状态**：pending arbitration 必须没有 active 金标、恰好两张 LLM 票；否则指标/定稿不一致。→ Task 2 测试钉死。
3. **单票定稿可回溯**：每个 finalized 的单票 pair 必须有 `finalize_single` 路由行且只有一张 LLM 票。→ Task 2 测试钉死。
4. **校准门禁真实可算**：`confidence_gate=1` 必须来自 items 的 ECE ≤ 0.15，不能硬编码。→ Task 1 测试钉死。
5. **两轮与 1–3 轮不碰撞**：第 4/5 轮商品必须与既有金标无 (query, product) 冲突；active label 全局唯一；基准集引用数 = 2。→ Task 2 测试钉死。

---

## File Structure

| 文件 | 职责 |
| --- | --- |
| `packages/worker/src/demo/constants.ts` | 新增 pro 配置、第 4/5 轮、基准集固定 ID |
| `packages/worker/src/demo/fixtures.ts` | 新增 16 个只用于级联轮的商品 |
| `packages/worker/src/demo/seed-rounds.ts` | 双评分员校准 + 共享 `seedCascadeRound` |
| `packages/worker/test/demo-seed-rounds.test.ts` | 轮次数量/状态、双配置/校准断言 |
| `packages/worker/test/demo-seed-cascade.test.ts` | 级联 DB 不变量 + API 验收（新文件） |
| `README.md` | 在线演示段补 5 轮/双评分员 |
| `CHANGELOG.md` | Unreleased 条目 |

---

### Task 1: 双 AI 评分员与校准结论

**Files:**
- Modify: `packages/worker/src/demo/constants.ts`
- Modify: `packages/worker/src/demo/seed-rounds.ts`（`seedGoldenAndLlm`）
- Test: `packages/worker/test/demo-seed-rounds.test.ts`

**Interfaces:**
- Consumes: `llmConfigs`、`llmCalibrationRuns`、`llmCalibrationItems`、`goldenTasks`、`DEFAULT_PROMPT_TEMPLATE`。
- Produces: `DEMO_LLM_CONFIG_PRO_ID = "demo-llm-config-pro"`；`seedGoldenAndLlm` 内部改为写入 2 个配置 + 2 条 done run，run 上带 `kappa`、`ece`、`confidenceGate`。

- [ ] **Step 1: 写失败测试**

在 `demo-seed-rounds.test.ts` 顶部补 `llmConfigs` 导入，并新增：

```ts
it("seeds two calibrated AI judges with kappa, ECE and a passing gate", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db);

  const configs = await db.select().from(llmConfigs);
  expect(configs).toHaveLength(2);
  expect(configs.every((c) => c.enabled === 1)).toBe(true);
  expect(new Set(configs.map((c) => c.model)).size).toBe(2);

  const runs = await db.select().from(llmCalibrationRuns);
  expect(runs).toHaveLength(2);
  for (const run of runs) {
    expect(run.status).toBe("done");
    expect(run.kappa).not.toBeNull();
    expect(run.ece).not.toBeNull();
    expect(run.ece!).toBeLessThanOrEqual(0.15);
    expect(run.confidenceGate).toBe(1);

    const items = await db
      .select()
      .from(llmCalibrationItems)
      .where(eq(llmCalibrationItems.runId, run.id));
    expect(items).toHaveLength(20);
    expect(items.every((i) => i.status === "done" && i.confidence !== null)).toBe(true);
  }

  // mini 16/20 correct, pro 19/20 correct.
  const correctByRun = new Map<string, number>();
  for (const run of runs) {
    const items = await db
      .select()
      .from(llmCalibrationItems)
      .where(eq(llmCalibrationItems.runId, run.id));
    correctByRun.set(run.id, items.filter((i) => i.correct === 1).length);
  }
  expect([...correctByRun.values()].sort()).toEqual([16, 19]);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter worker test -- demo-seed-rounds`
Expected: FAIL — `expected 2, received 1`（配置/run 仍只有一条）。

- [ ] **Step 3: 实现**

`constants.ts` 增加：

```ts
export const DEMO_LLM_CONFIG_PRO_ID = "demo-llm-config-pro";
```

`seed-rounds.ts` 的 `seedGoldenAndLlm` 改为：

- 配置数组：
  - `{ id: DEMO_LLM_CONFIG_ID, name: "演示评分员 mini", model: "demo-judge-mini", endpoint: "https://demo.invalid/v1" }`
  - `{ id: DEMO_LLM_CONFIG_PRO_ID, name: "演示评分员 pro", model: "demo-judge-pro", endpoint: "https://demo-pro.invalid/v1" }`
  - 两者 `provider: "openai_compatible"`, `apiKey: null`, `enabled: 1`, `promptVersion: 1`, `promptTemplate: DEFAULT_PROMPT_TEMPLATE`。
- 每条 run 构造 20 个 item（`i = 0..19`，`expected = picked[i].grade`）：
  - mini：`correct = i % 5 !== 0`（16 对）；`confidence = correct ? 0.88 + (i % 5) * 0.01 : 0.2 + (i % 3) * 0.03`。
  - pro：`correct = i !== 7`（19 对）；`confidence = correct ? 0.94 + (i % 5) * 0.01 : 0.4`。
  - `llmGrade = correct ? expected : differ(expected)`；`correct: correct ? 1 : 0`；`reason: LLM_REASONS[hashInt(...) % 3]`。
- 用现有函数计算并写入 run：
  - `kappa = weightedCohensKappa(items.map(i => [i.expectedGrade, i.llmGrade]), 3)`
  - `ece = computeEce(items)`
  - `confidenceGate = ece === null ? null : ece <= CONFIDENCE_GATE_MAX_ECE ? 1 : 0`
  - import：`weightedCohensKappa`（`../judging/kappa`）、`computeEce`/`CONFIDENCE_GATE_MAX_ECE`（`../llm/calibration-metrics`）。
- run id 固定：`demo-cal-run-1`（mini）、`demo-cal-run-2`（pro）；item id 形如 `demo-cal-item-mini-${i+1}` / `demo-cal-item-pro-${i+1}`。
- run `createdAt` 分别 `daysAgo(6)` / `daysAgo(5)`。
- 保留原有 golden tasks 写入。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter worker test -- demo-seed-rounds`
Expected: PASS（含新校准用例）。

- [ ] **Step 5: Commit**

```bash
git add packages/worker/src/demo/constants.ts packages/worker/src/demo/seed-rounds.ts packages/worker/test/demo-seed-rounds.test.ts
git commit -m "feat(demo): seed two calibrated AI judges"
```

---

### Task 2: 级联商品池 + 第 4/5 轮

**Files:**
- Modify: `packages/worker/src/demo/constants.ts`（第 4/5 轮、基准集 ID）
- Modify: `packages/worker/src/demo/fixtures.ts`（16 个级联商品）
- Modify: `packages/worker/src/demo/seed-rounds.ts`（`RoundWrites`、`cascadeItemsFor`、`seedCascadeRound`、`seedDemoRounds`）
- Test: `packages/worker/test/demo-seed-rounds.test.ts`、新建 `packages/worker/test/demo-seed-cascade.test.ts`

**Interfaces:**
- Produces:
  - `DEMO_ROUND_4_ID = "demo-round-4"`、`DEMO_ROUND_5_ID = "demo-round-5"`、`DEMO_QUERY_SET_BENCHMARK_ID = "demo-qs-benchmark"`。
  - `DEMO_CASCADE_PRODUCTS: DemoProduct[]`（16 条；每类目 4 条：1 条 baseline-only，3 条 regression-only）。
  - `cascadeItemsFor(queryId: string, variant: "baseline" | "regression"): PersistItem[]`。
  - 内部 `seedCascadeRound(db, spec: CascadeRoundSpec): Promise<void>`。
- Consumes: Task 1 的 `DEMO_LLM_CONFIG_PRO_ID`；`querySetMembers`、`RoundWrites`。

- [ ] **Step 1: 先更新轮次总数测试，再写级联失败测试**

`demo-seed-rounds.test.ts` 第一个用例改为：

```ts
it("seeds five rounds with consistent metrics semantics", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db);

  const rounds = await db.select().from(evalRounds).orderBy(asc(evalRounds.id));
  expect(rounds.map((r) => r.id)).toEqual([
    "demo-round-1", "demo-round-2", "demo-round-3", "demo-round-4", "demo-round-5",
  ]);
  expect(rounds.map((r) => r.status)).toEqual([
    "done", "done", "rating", "done", "arbitrating",
  ]);

  // existing active-label uniqueness + reuse + calibration assertions stay
});
```

新建 `demo-seed-cascade.test.ts`，先写 DB 不变量：

```ts
it("seeds two cascade rounds with routing-derived votes and labels", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db);

  for (const [roundId, single, escalate, resolvedArb, pendingArb] of [
    [DEMO_ROUND_4_ID, 31, 8, 2, 0],
    [DEMO_ROUND_5_ID, 29, 10, 1, 1],
  ] as const) {
    const round = (await db.select().from(evalRounds).where(eq(evalRounds.id, roundId)))[0];
    const config = JSON.parse(round.config);
    expect(config.judging.mode).toBe("llm_cascade");
    expect(config.judging.llm_config_ids).toEqual([DEMO_LLM_CONFIG_ID, DEMO_LLM_CONFIG_PRO_ID]);
    expect(round.querySetId).toBe(DEMO_QUERY_SET_BENCHMARK_ID);

    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
    const routings = await db.select().from(llmCascadeRoutings).where(eq(llmCascadeRoutings.roundId, roundId));
    expect(roundPairs).toHaveLength(39);
    expect(routings).toHaveLength(39);
    expect(routings.filter((r) => r.decision === "finalize_single")).toHaveLength(single);
    expect(routings.filter((r) => r.decision === "escalate")).toHaveLength(escalate);

    const byPair = new Map(routings.map((r) => [r.pairId, r]));
    for (const pair of roundPairs) {
      const routing = byPair.get(pair.id);
      expect(routing).toBeTruthy();
      const triggers = JSON.parse(routing!.triggers) as string[];
      const votes = await db
        .select()
        .from(judgments)
        .where(and(eq(judgments.pairId, pair.id), eq(judgments.source, "llm")));
      if (routing!.decision === "finalize_single") {
        expect(triggers).toEqual([]);
        expect(votes).toHaveLength(1);
      } else {
        expect(triggers).toHaveLength(1);
        expect(votes).toHaveLength(2);
      }
    }

    // every finalized pair has exactly one active label; pending arbitration has none
    const labels = await db.select().from(goldLabels).where(
      and(eq(goldLabels.projectId, DEMO_PROJECT_ID), eq(goldLabels.active, 1)),
    );
    const labelKeys = new Set(labels.map((l) => `${l.queryId}:${l.productId}`));
    for (const pair of roundPairs) {
      if (pair.status === "finalized") {
        expect(labelKeys.has(`${pair.queryId}:${pair.productId}`)).toBe(true);
      }
    }
    const pending = roundPairs.filter((p) => p.status === "arbitration");
    expect(pending).toHaveLength(pendingArb);
    for (const pair of pending) {
      expect(labelKeys.has(`${pair.queryId}:${pair.productId}`)).toBe(false);
      const votes = await db
        .select()
        .from(judgments)
        .where(and(eq(judgments.pairId, pair.id), eq(judgments.source, "llm")));
      expect(votes).toHaveLength(2);
    }
    const arbitrationLabels = labels.filter((l) => l.source === "arbitration" &&
      roundPairs.some((p) => p.queryId === l.queryId && p.productId === l.productId));
    expect(arbitrationLabels).toHaveLength(resolvedArb);
  }

  // benchmark set is referenced by exactly two rounds
  const referencing = await db
    .select()
    .from(evalRounds)
    .where(eq(evalRounds.querySetId, DEMO_QUERY_SET_BENCHMARK_ID));
  expect(referencing).toHaveLength(2);
});
```

再加触发器断言：

```ts
it("keeps audit-triggered pairs agreeing and slice categories truthful", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db);

  for (const roundId of [DEMO_ROUND_4_ID, DEMO_ROUND_5_ID]) {
    const round = (await db.select().from(evalRounds).where(eq(evalRounds.id, roundId)))[0];
    const sliceCategories = new Set(JSON.parse(round.config).judging.routing.slice_categories);
    expect(sliceCategories.size).toBeGreaterThan(0);

    const routings = await db.select().from(llmCascadeRoutings).where(eq(llmCascadeRoutings.roundId, roundId));
    for (const routing of routings) {
      const triggers = JSON.parse(routing.triggers) as string[];
      const votes = await db
        .select({ grade: judgments.grade })
        .from(judgments)
        .where(and(eq(judgments.pairId, routing.pairId), eq(judgments.source, "llm")));
      if (triggers.includes("audit")) {
        expect(votes).toHaveLength(2);
        expect(votes[0].grade).toBe(votes[1].grade);
      }
      if (triggers.includes("slice")) {
        const pair = (await db.select().from(pairs).where(eq(pairs.id, routing.pairId)))[0];
        const query = (await db.select().from(queries).where(eq(queries.id, pair.queryId)))[0];
        expect(sliceCategories.has(query.category!)).toBe(true);
      }
    }
  }
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter worker test -- demo-seed-cascade demo-seed-rounds`
Expected: FAIL — 只有 3 轮 / 无级联表数据。

- [ ] **Step 3: 实现 fixtures 与常量**

`constants.ts` 增加第 4/5 轮与基准集 ID。

`fixtures.ts` 增加 `DEMO_CASCADE_PRODUCTS`，每类目 4 条，ID 为：
- 数码 `P1013`–`P1016`
- 家电 `P2013`–`P2016`
- 服饰 `P3013`–`P3016`
- 美妆 `P4013`–`P4016`

每类目第 1 条（`P10xx`/`P20xx`/`P30xx`/`P40xx` 中最小号）是第 4 轮 baseline-only 商品；后 3 条是第 5 轮 regression-only 商品。标题/价格/attrs 按现有商品风格写真实感中文电商数据。

- [ ] **Step 4: 实现共享级联种子**

`seed-rounds.ts`：

```ts
const CASCADE_PRODUCTS_BY_CATEGORY = new Map<string, DemoProduct[]>();
for (const p of DEMO_CASCADE_PRODUCTS) { /* same grouping pattern */ }

const QUERY_CATEGORY = new Map(
  DEMO_QUERIES.map((q, i) => [`demo-q-${i + 1}`, q.category]),
);

function cascadeItemsFor(
  queryId: string,
  variant: "baseline" | "regression",
): PersistItem[] {
  // baseline: [offset 5, offset 10, cascadePool[0]]
  // regression: [cascadePool[1], cascadePool[2], cascadePool[3]]
  // ranks 1..3, same k*3 + offset formula as itemsFor
}
```

`RoundWrites` 扩展：

```ts
routings: (typeof llmCascadeRoutings.$inferInsert)[];
jobs: (typeof llmJobs.$inferInsert)[];
```

`emptyWrites()` 初始化空数组；`flushRoundWrites` 追加对应 `db.insert(...)`。

新增：

```ts
interface CascadeRoundSpec {
  id: string;
  name: string;
  createdAt: Date;
  finalStatus: "done" | "arbitrating";
  variant: "baseline" | "regression";
  escalate: (pairIndex: number) => boolean;
  resolvedDisagreements: number;
}

async function seedCascadeRound(db: DrizzleDb, spec: CascadeRoundSpec): Promise<void>
```

实现规则：

1. 插入 round：`status: "draft"`, `config: "{}"`, `querySetId: DEMO_QUERY_SET_BENCHMARK_ID`。
2. 从 `querySetMembers` 取 `DEMO_QUERY_SET_BENCHMARK_ID` 的 queryId（按 queryId asc），对每个 query `persistQueryResults(..., cascadeItemsFor(q, spec.variant), FINGERPRINT_FIELDS, 0)`。
3. `detectReuse`（预期 no-op）。
4. 按 `queryId, rank` 读 pairs；按 `spec.escalate(p)` 选升级 pair。
5. 触发器按升级 ordinal 固定循环：
   - `["audit", "confidence", "slice"][ordinal % 3]`
   - 分歧 ordinal 固定为 `1` 和 `4`（两者都会落在 `confidence`）；`ordinal < spec.resolvedDisagreements` 的为已仲裁，其余为待仲裁。
   - `slice_categories` = 所有 slice 升级 pair 的 query 类目去重集合；round config 在算完后用 `db.update(evalRounds).set({ config, status })` 写入。
6. 每个 pair：
   - 主票 `grade = baseGrade(queryText, productId)`；`confidence = trigger === "confidence" ? 0.55 + (p % 10) / 100 : 0.88 + (p % 10) / 100`。
   - 升级 pair 的次票 `grade = disagree ? differ(primary) : primary`；`confidence = 0.9 + (p % 5) / 100`。
   - 单票：1 张 `llm` judgment、label `source: "llm"`、`finalized`、routing `finalize_single`、1 个 primary job。
   - 升级一致：2 张 `llm` judgment、label `source: "llm"`、`finalized`、routing `escalate` + `triggers: JSON.stringify([trigger])` + `secondaryJobId`、2 个 jobs。
   - 升级分歧且已处理：2 张 `llm` judgment + 复用 `accumulateArbitration(w, pair, fingerprint, [], primaryGrade, secondaryGrade, arbId)`；routing/jobs 同上。
   - 升级分歧待仲裁：2 张 `llm` judgment、`w.arbitrationPairIds.push(pair.id)`、routing/jobs 同上；不写 label/arbitration。
   - `judgments` 行：`assignmentId: null`, `judgeId: null`, `llmConfigId` 分别 mini/pro，`confidence` 写入。
   - `llmJobs`：`status: "success"`, `attempts: 1`, `promptVersion: 1`, model 分别 `LLM_MODEL` / `demo-judge-pro`。
7. `flushRoundWrites`；round config 写：

```json
{
  "top_n": 3,
  "judging": {
    "mode": "llm_cascade",
    "llm_config_ids": ["demo-llm-config", "demo-llm-config-pro"],
    "routing": {
      "confidence_threshold": 0.8,
      "audit_ratio": 0.1,
      "confidence_trigger": true,
      "new_category_ratio": 1.0,
      "slice_categories": [<computed>]
    }
  }
}
```

status 写 `spec.finalStatus`。

`seedDemoRounds` 末尾：

```ts
await seedCascadeRound(db, {
  id: DEMO_ROUND_4_ID,
  name: "第 4 轮 · AI 级联（基线）",
  createdAt: daysAgo(3),
  finalStatus: "done",
  variant: "baseline",
  escalate: (p) => p % 5 === 1,
  resolvedDisagreements: 2,
});
await seedCascadeRound(db, {
  id: DEMO_ROUND_5_ID,
  name: "第 5 轮 · AI 级联（回归）",
  createdAt: new Date(),
  finalStatus: "arbitrating",
  variant: "regression",
  escalate: (p) => p % 4 === 1,
  resolvedDisagreements: 1,
});
```

预期结果：
- 第 4 轮：39 对 / 31 单票 / 8 升级（audit 3、confidence 3、slice 2）/ 2 仲裁定稿 / done / Token 节省 79.5%。
- 第 5 轮：39 对 / 29 单票 / 10 升级（audit 4、confidence 3、slice 3）/ 1 仲裁定稿 + 1 待仲裁 / arbitrating / Token 节省 74.4%。

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm --filter worker test -- demo-seed-cascade demo-seed-rounds`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add packages/worker/src/demo/constants.ts packages/worker/src/demo/fixtures.ts packages/worker/src/demo/seed-rounds.ts packages/worker/test/demo-seed-rounds.test.ts packages/worker/test/demo-seed-cascade.test.ts
git commit -m "feat(demo): seed baseline and regression cascade rounds"
```

---

### Task 3: API 验收 + 文档 + 全量回归

**Files:**
- Test: `packages/worker/test/demo-seed-cascade.test.ts`（补 API 用例）
- Modify: `README.md`（在线演示段）
- Modify: `CHANGELOG.md`（Unreleased）

**Interfaces:**
- Consumes: Task 1/2 的种子；`app.request` + demo 管理员登录。
- Produces: 无新代码接口，只验证既有 API 能读出种子数据。

- [ ] **Step 1: 写 API 验收测试**

在 `demo-seed-cascade.test.ts` 增加登录 helper 与用例：

```ts
async function loginDemoAdmin(): Promise<string> {
  const res = await app.request(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: DEMO_ADMIN_EMAIL, password: DEMO_PASSWORD }),
  }, env as Env);
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0];
}
```

断言：

```ts
const cookie = await loginDemoAdmin();
const headers = { cookie };

const routing = await app.request(
  `${BASE}/api/rounds/${DEMO_ROUND_5_ID}/routing-report`,
  { headers },
  env as Env,
);
expect(routing.status).toBe(200);
const report = await routing.json();
expect(report.mode).toBe("llm_cascade");
expect(report.total_pairs).toBe(39);
expect(report.single_vote).toBe(29);
expect(report.escalated).toBe(10);
expect(report.two_vote).toBe(10);
expect(report.triggers).toEqual({ confidence: 3, slice: 3, audit: 4 });
expect(report.second_vote_agreement_rate).toBeCloseTo(0.8);
expect(report.audit_disagreement_rate).toBe(0);
expect(report.token_savings).toBeCloseTo(29 / 39);

const metrics = await app.request(
  `${BASE}/api/rounds/${DEMO_ROUND_5_ID}/metrics`,
  { headers },
  env as Env,
);
expect(metrics.status).toBe(200);
const metricsBody = await metrics.json();
expect(metricsBody.total_pairs).toBe(39);
expect(metricsBody.graded_pairs).toBe(38);
expect(metricsBody.coverage.llm).toBe(37);
expect(metricsBody.coverage.arbitration).toBe(1);
expect(
  metricsBody.coverage.reused +
  metricsBody.coverage.human_agreed +
  metricsBody.coverage.human_llm +
  metricsBody.coverage.llm +
  metricsBody.coverage.arbitration,
).toBe(metricsBody.graded_pairs);

const sets = await app.request(
  `${BASE}/api/projects/${DEMO_PROJECT_ID}/query-sets`,
  { headers },
  env as Env,
);
const benchmark = (await sets.json()).sets.find((s) => s.id === DEMO_QUERY_SET_BENCHMARK_ID);
expect(benchmark.referenced_rounds).toBe(2);

const configs = await app.request(
  `${BASE}/api/projects/${DEMO_PROJECT_ID}/llm-configs`,
  { headers },
  env as Env,
);
expect((await configs.json()).configs).toHaveLength(2);

const calibrations = await app.request(
  `${BASE}/api/projects/${DEMO_PROJECT_ID}/llm-calibrations`,
  { headers },
  env as Env,
);
const runs = (await calibrations.json()).runs;
expect(runs).toHaveLength(2);
for (const run of runs) {
  expect(run.status).toBe("done");
  expect(run.confidence_gate).toBe(1);
  expect(run.kappa).not.toBeNull();
  expect(run.ece).not.toBeNull();
}
```

同时补第 4 轮 routing-report 断言：`single_vote: 31`, `escalated: 8`, `triggers: { confidence: 3, slice: 2, audit: 3 }`, `token_savings ≈ 31/39`, `second_vote_agreement_rate: 0.75`, `audit_disagreement_rate: 0`。

- [ ] **Step 2: 跑测试确认通过**

Run: `pnpm --filter worker test -- demo-seed-cascade`
Expected: PASS（Task 2 的实现已让 API 读出数据）。

- [ ] **Step 3: 更新 README**

在 `README.md` 的「在线演示」列表补一条：

```md
- 演示项目含 5 个轮次：第 4 轮 AI 级联基线（已完结）与第 5 轮 AI 级联回归（待仲裁，运行台焦点）；两个 AI 评分员均已完成校准（κ / ECE / 置信度门禁）
```

管理员能力那句补「AI 级联路由报表 / 待仲裁案例」。

- [ ] **Step 4: 更新 CHANGELOG**

顶部加：

```md
## [Unreleased]

### 演示数据

- Demo 种子新增两条 AI 级联轮次（基线 done / 回归 arbitrating）、双 AI 评分员与校准结论（weighted κ / ECE / 置信度门禁）、核心基准集引用；运行台、路由报表、仲裁台与 AI roster 开箱即有数据
```

- [ ] **Step 5: 全量回归**

Run:

```bash
pnpm --filter worker test
pnpm --filter web test
pnpm --filter web build
```

Expected: 全部 PASS；无前端改动但确认构建不回归。

- [ ] **Step 6: Commit**

```bash
git add README.md CHANGELOG.md packages/worker/test/demo-seed-cascade.test.ts
git commit -m "docs: document demo cascade rounds"
```

---

## Manual Acceptance（部署后）

1. 部署 demo 环境并调用一次 `POST /api/demo/reset`（Bearer `DEMO_RESET_TOKEN`）。
2. 用 `demo-admin@queryjudge.dev / demo2026` 登录：
   - 运行台焦点应是「第 5 轮 · AI 级联（回归）」；KPI：AI 独立定稿 37、仲裁 1、Token 节省约 74.4%。
   - 第 5 轮「路由」Tab：单票 29、升级 10、触发器 3/3/4、第二票一致率 80%、审计流分歧率 0%。
   - 仲裁台应有第 5 轮待仲裁案例；提交后轮次转 done，并可能触发一次自动抽样重评。
   - 第 4 轮详情：done，Token 节省约 79.5%，覆盖率 AI 37 / 仲裁 2；可与第 5 轮对比。
   - AI 评分员页：两张卡，门禁均「通过」，κ / ECE 有值；新建轮次向导默认 AI 级联可用且无「主力未校准」警告。
   - 查询集页：「核心基准集（分层）」引用轮次数 = 2。
3. 用 `demo-rater@queryjudge.dev / demo2026` 登录：第 3 轮仍有可领取的 pending pair，标注流程不受级联轮影响。

---

## 执行建议

这份计划的三块改动集中在一个 `seed-rounds.ts`，任务之间有严格的接口依赖（校准 → 级联轮 → API 验收），**建议 Native 方式执行**：一个实现者连续做完，最后跑全量测试并做一次 code review；比每个 task 起一个新 subagent 更不容易把两轮的路由/标签写漂。
