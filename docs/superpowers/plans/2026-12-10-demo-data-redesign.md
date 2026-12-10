# Demo 数据集重设计实施计划（耳机案例 · 100 对/轮）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `@queryjudge/core` 的 demo 种子重做成 Landing 的耳机案例：10 条查询 × Top 10 = 100 对/轮，6 轮覆盖人工基线 → AI + 人 → AI 双评 → AI 级联 → 级联回归 → 失效草稿，并带真实复用、指标对比、黄金题、审计重评与失效队列。

**Architecture:** fixtures 负责“查询/商品/每轮排名/最终 grade”的纯数据；seed-base 负责租户、用户、查询库、固定查询集与搜索源；seed-rounds 复用现有 `persistQueryResults` / `detectReuse` / `batchInChunks` / `accumulate*` 写入语义，按轮累积 writes 后批量落库。测试用真实 D1 迁移 + demo seed + HTTP API 断言，不手写 report 数字。

**Tech Stack:** TypeScript, Drizzle, D1/SQLite, Hono, Vitest, `@queryjudge/core`。

**Spec:** `docs/superpowers/specs/2026-12-10-demo-data-redesign-design.md`

## Global Constraints

- 每轮 **100 对** = 10 条查询 × Top 10；R1–R6 全部引用同一个 `demo-qs-benchmark`。
- 查询 #1–#10 的 ID、文本、category、query_type、frequency 必须与 spec §7.1 表逐字一致（category 是查询子类目；商品快照 category 用商品形态子类目）。
- R1–R5 是主线；R6 是 `draft`。R6 为 **95 自动复用 + 5 invalidated**，没有 pending 新样本。
- 所有 demo 行固定 `demo-` 前缀；seed 幂等（wipe + 重插）。
- 判分 4 级（0–3）；所有指标由真实 rank/grade/judgment/label 计算，禁止在 seed/API 写死 report 数字。
- 复用计数必须由 `detectReuse` 自然产生：R2 70、R3 80、R4 30、R5 40、R6 95。
- R4：30 reused / 70 fresh；49 single / 21 escalate；triggers slice 10 / confidence 4 / audit 7；token_savings 0.49。
- R5：40 reused / 60 fresh；42 single / 18 escalate；triggers slice 10 / confidence 2 / audit 6；token_savings 0.42；1 个待仲裁。
- 级联 slice 匹配 **product snapshot category**，`slice_categories = ["儿童耳机"]`；R4/R5 查询 #9 的 10 个商品全部是 `儿童耳机` 且全部为新鲜对；`new_category_ratio = 0`。
- R1 200 张 human 初始票 + 20 仲裁；R2 30 human + 30 LLM，24 human_llm 标签 + 6 arbitration 标签；R3 40 LLM，16 llm 标签 + 4 arbitration 标签。
- R4 3 个 `resample_records`，1 个 overturned=1 并已仲裁为 v2；R5 2 个 overturned=0。R5 另有 4 个 `kind="resample"`、status=`assigned`、userId=`demo-user-rater` 的待提交任务。
- 任务内黄金题：R1 10（9 对）、R2 8（8 对）、R4 6（6 对）、R5 6（6 对）。
- 不 seed 成员停用；所有 rater qualification 保持 qualified；不 seed API token。
- 测试命令：`pnpm --filter @queryjudge/core test -- <pattern>`；全量 `pnpm --filter @queryjudge/core test`。

## Review Focus

1. **slice 用错 category**：R4/R5 若把商品 category 全设成同一值，或 slice 匹配 query category，会把 70/60 个新鲜对全部升级；测试必须钉死“只有查询 #9 的 10 个新鲜对带 slice”。
2. **复用计数与指纹**：排名换序不应制造 fresh；只有新的 `(query, product)` 对才 fresh；R6 的 5 个变化必须改变 title/price 指纹并进 invalidated，而不是 pending。
3. **R6 启动悬空**：R6 不能有预置 pending 新样本；reuse 路径必须 100% 定稿，rejudge 路径必须依赖现有 invalidations 路由 enqueue LLM jobs。
4. **审计翻案语义**：R4 的 overturned 对必须同时有 resample judgment + record、pair 回 arbitration、active label v1 关闭/v2 仲裁标签；metrics 的 `resample_overturns` 必须为 1。
5. **人机/双 AI 标签来源**：R2 的 24 条 human_llm、R3 的 16 条 llm 必须来自真实票合流；不能把 reused 或 arbitration 错记成 human_llm/llm。
6. **指标可复算**：R1/R2 的 NDCG/Precision/MRR 目标若达不到，不能改 API 或写死；只能调 fixture 的 rank/grade，或在 spec 允许的容差/优先级内记录裁决。

---

### Task 1: 耳机 fixtures 与 6 轮排名计划

**Files:**
- Modify: `packages/core/src/demo/fixtures.ts`（整体替换）
- Create: `packages/core/test/demo-fixtures.test.ts`

**Interfaces:**
- Produces:
```ts
export interface DemoQuery {
  id: string; text: string; category: string; queryType: string; frequency: number;
}
export type DemoProductCategory =
  | "头戴式耳机" | "真无线耳机" | "有线耳机" | "游戏耳机"
  | "骨传导耳机" | "儿童耳机" | "耳机配件";
export interface DemoProduct {
  productId: string; title: string; category: DemoProductCategory;
  price: string; attrs: Record<string, string>;
}
export interface DemoRankItem {
  productId: string;
  grade: 0 | 1 | 2 | 3;
  snapshot?: { title?: string; price?: string; attrs?: Record<string, string> };
}
export interface DemoRoundPlan { rankings: Record<string, DemoRankItem[]> }
export type DemoRoundKey = "r1" | "r2" | "r3" | "r4" | "r5" | "r6";
export const DEMO_QUERIES: DemoQuery[];
export const DEMO_PRODUCTS: DemoProduct[];
export const DEMO_ROUND_PLANS: Record<DemoRoundKey, DemoRoundPlan>;
export const DEMO_SLICE_CATEGORY: "儿童耳机";
```
- `DEMO_QUERIES` 的 10 条必须与 spec §7.1 表一致，ID 为 `demo-q-1`…`demo-q-10`。
- `DEMO_PRODUCTS` 80–100 个唯一 productId，category 只能是上面的枚举；儿童耳机商品至少 20 个。
- 每轮每条 query 恰好 10 个 rank item；R2/R3/R4/R5/R6 的复用计数必须分别为 70/80/30/40/95（复用 = 同 `(query, product)` 且无 snapshot override）。

- [ ] **Step 1: 写 fixtures 不变量测试**

```ts
import { describe, expect, it } from "vitest";
import {
  DEMO_PRODUCTS, DEMO_QUERIES, DEMO_ROUND_PLANS, DEMO_SLICE_CATEGORY,
  type DemoRoundKey,
} from "../src/demo/fixtures";

const ROUNDS: DemoRoundKey[] = ["r1", "r2", "r3", "r4", "r5", "r6"];
const keysFor = (round: DemoRoundKey): Set<string> => {
  const plan = DEMO_ROUND_PLANS[round];
  return new Set(Object.entries(plan.rankings).flatMap(([q, items]) =>
    items.map((i) => `${q}|${i.productId}`)));
};
const reusableKeysFor = (round: DemoRoundKey): Set<string> => {
  const plan = DEMO_ROUND_PLANS[round];
  return new Set(Object.entries(plan.rankings).flatMap(([q, items]) =>
    items.filter((i) => i.snapshot === undefined)
      .map((i) => `${q}|${i.productId}`)));
};

describe("demo fixtures", () => {
  it("defines the ten headphone queries from the spec", () => {
    expect(DEMO_QUERIES.map((q) => [q.id, q.text, q.category, q.queryType, q.frequency])).toEqual([
      ["demo-q-1", "无线降噪耳机", "头戴耳机", "product_seek", 5200],
      ["demo-q-2", "入耳式降噪耳机", "真无线耳机", "product_seek", 4800],
      ["demo-q-3", "适合小耳道的无线耳机", "真无线耳机", "long_tail", 900],
      ["demo-q-4", "头戴式蓝牙耳机", "头戴耳机", "product_seek", 2600],
      ["demo-q-5", "运动防水蓝牙耳机", "真无线耳机", "product_seek", 2100],
      ["demo-q-6", "有线降噪耳机", "有线耳机", "product_seek", 1500],
      ["demo-q-7", "游戏耳机 低延迟", "游戏耳机", "product_seek", 1800],
      ["demo-q-8", "骨传导耳机 跑步", "骨传导耳机", "long_tail", 700],
      ["demo-q-9", "儿童耳机 护耳", "儿童耳机", "long_tail", 500],
      ["demo-q-10", "耳机替换耳罩", "耳机配件", "category_browse", 300],
    ]);
  });

  it("defines 80–100 unique products with valid categories and enough kids SKUs", () => {
    expect(DEMO_PRODUCTS.length).toBeGreaterThanOrEqual(80);
    expect(DEMO_PRODUCTS.length).toBeLessThanOrEqual(100);
    expect(new Set(DEMO_PRODUCTS.map((p) => p.productId)).size).toBe(DEMO_PRODUCTS.length);
    expect(DEMO_PRODUCTS.filter((p) => p.category === DEMO_SLICE_CATEGORY).length)
      .toBeGreaterThanOrEqual(20);
  });

  it("gives every round 10 queries × 10 ranks and only existing products", () => {
    const productIds = new Set(DEMO_PRODUCTS.map((p) => p.productId));
    for (const round of ROUNDS) {
      expect(Object.keys(DEMO_ROUND_PLANS[round].rankings).sort())
        .toEqual(DEMO_QUERIES.map((q) => q.id).sort());
      for (const q of DEMO_QUERIES) {
        const items = DEMO_ROUND_PLANS[round].rankings[q.id];
        expect(items).toHaveLength(10);
        for (const item of items) {
          expect(productIds.has(item.productId)).toBe(true);
          expect([0, 1, 2, 3]).toContain(item.grade);
        }
      }
    }
  });

  it("produces the target reuse counts", () => {
    const r1 = keysFor("r1");
    const r2 = keysFor("r2");
    const r3 = keysFor("r3");
    const r4 = keysFor("r4");
    const r5 = keysFor("r5");
    const r6 = keysFor("r6");
    const r6Reusable = reusableKeysFor("r6");
    const intersect = (a: Set<string>, b: Set<string>) => [...a].filter((k) => b.has(k)).length;
    expect(intersect(r2, r1)).toBe(70);
    expect(intersect(r3, new Set([...r1, ...r2]))).toBe(80);
    expect(intersect(r4, new Set([...r1, ...r2, ...r3]))).toBe(30);
    expect(intersect(r5, r4)).toBe(40);
    expect(r6.size).toBe(100);
    const overrides = DEMO_ROUND_PLANS.r6.rankings;
    expect(Object.values(overrides).flat().filter((i) => i.snapshot !== undefined)).toHaveLength(5);
    expect(intersect(r6Reusable, r5)).toBe(95);
  });

  it("keeps the 10 child-headphone pairs fresh and sliceable in R4/R5", () => {
    const r4Kids = DEMO_ROUND_PLANS.r4.rankings["demo-q-9"];
    const r5Kids = DEMO_ROUND_PLANS.r5.rankings["demo-q-9"];
    const productCategory = new Map(DEMO_PRODUCTS.map((p) => [p.productId, p.category]));
    expect(r4Kids.every((i) => productCategory.get(i.productId) === DEMO_SLICE_CATEGORY)).toBe(true);
    expect(r5Kids.every((i) => productCategory.get(i.productId) === DEMO_SLICE_CATEGORY)).toBe(true);
    const prior = new Set([
      ...DEMO_ROUND_PLANS.r1.rankings["demo-q-9"],
      ...DEMO_ROUND_PLANS.r2.rankings["demo-q-9"],
      ...DEMO_ROUND_PLANS.r3.rankings["demo-q-9"],
    ].map((i) => i.productId));
    expect(r4Kids.every((i) => !prior.has(i.productId))).toBe(true);
    const r4Ids = new Set(r4Kids.map((i) => i.productId));
    expect(r5Kids.every((i) => !r4Ids.has(i.productId))).toBe(true);
  });

  it("matches the Landing hero board grades for 无线降噪耳机 in R2", () => {
    const items = DEMO_ROUND_PLANS.r2.rankings["demo-q-1"];
    expect(items.slice(0, 4).map((i) => i.grade)).toEqual([3, 2, 1, 0]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @queryjudge/core test -- demo-fixtures`
Expected: FAIL — old fixtures export different shapes / no `DEMO_ROUND_PLANS`.

- [ ] **Step 3: Implement the corpus and plans**

- 写 10 条查询，严格用 spec 的 ID/文本/category/query_type/frequency。
- 写 80–100 个商品；每个 query 的 10 个结果有语义合理的 grade（头戴/入耳/配件等），并在 R2 `demo-q-1` 前 4 名满足 `[3,2,1,0]`。
- 按 Task 的复用计数构造每轮排名：R2 换入 30 个新 `(query,product)`，R3 换入 20 个，R4 换入 70 个，R5 换入 60 个，R6 保持 R5 的 100 个 key、只给 5 个 item 加 `snapshot` 变化。
- 儿童耳机商品池 ≥20；R4/R5 的 `demo-q-9` 全部用儿童耳机商品，且两轮使用不同的商品。
- `DEMO_SLICE_CATEGORY = "儿童耳机"`。
- 不在 fixtures 里写任何指标；只写 rank/grade。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @queryjudge/core test -- demo-fixtures`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/demo/fixtures.ts packages/core/test/demo-fixtures.test.ts
git commit -m "feat(demo): define headphone fixtures and six round plans"
```

---

### Task 2: 查询库、固定查询集与搜索源

**Files:**
- Modify: `packages/core/src/demo/constants.ts`
- Modify: `packages/core/src/demo/seed-base.ts`
- Modify: `packages/core/test/demo-seed-base.test.ts`

**Interfaces:**
- Produces: `DEMO_ROUND_6_ID = "demo-round-6"`。
- `seedDemoBase(db, passwords)` 继续签名不变；查询行使用 `DEMO_QUERIES[i].id`（不再拼 `demo-q-${i+1}`）。
- 只创建一个查询集 `demo-qs-benchmark`，显示名 `耳机类目 · 核心查询集`；`method="stratified"`，`tiers={head:0.2, mid:0.4, tail:0.4}`，`quota={head:2, mid:4, tail:4}`，seed 固定 `20261101`；10 个 members 全部 `source="sampled"`、`inclusionProb=1`。
- 项目名改为 `耳机类目排序改版（演示）`；两个搜索源保留，主源显示名 `耳机搜索 · Elasticsearch`，`demo-ss-rest` 保持通用 REST 示范。

- [ ] **Step 1: 写失败的 base 测试**

在 `demo-seed-base.test.ts` 把旧的 26 条查询 / 两套查询集断言改为：

```ts
expect(await db.select().from(queries)).toHaveLength(DEMO_QUERIES.length);
const sets = await db.select().from(querySets);
expect(sets.map((s) => s.id)).toEqual(["demo-qs-benchmark"]);
const benchmark = sets[0];
expect(benchmark.name).toBe("耳机类目 · 核心查询集");
expect(benchmark.method).toBe("stratified");
const spec = JSON.parse(benchmark.spec);
expect(spec.strata.quota).toEqual({ head: 2, mid: 4, tail: 4 });
expect(spec.library_size).toBe(10);
const members = await db.select().from(querySetMembers)
  .where(eq(querySetMembers.querySetId, "demo-qs-benchmark"));
expect(members).toHaveLength(10);
expect(members.every((m) => m.source === "sampled" && m.inclusionProb === 1)).toBe(true);
expect(members.reduce<Record<string, number>>((acc, m) => {
  acc[m.stratum ?? ""] = (acc[m.stratum ?? ""] ?? 0) + 1;
  return acc;
}, {})).toEqual({ head: 2, mid: 4, tail: 4 });
const sources = await db.select().from(searchSources);
expect(sources.map((s) => s.name).sort()).toEqual(["耳机搜索 · Elasticsearch", "演示通用 REST 源"].sort());
const project = (await db.select().from(projects).where(eq(projects.id, DEMO_PROJECT_ID)))[0];
expect(project.name).toBe("耳机类目排序改版（演示）");
expect(DEMO_ROUND_6_ID).toBe("demo-round-6");
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-base`
Expected: FAIL — 26 queries / two sets / old project name.

- [ ] **Step 3: Update constants and seed-base**

- `constants.ts` 增加 `DEMO_ROUND_6_ID`。
- `seed-base.ts` 的 queries 插入改为 `id: q.id`。
- 删除 `demo-qs-traffic` spec；只保留 benchmark，按上面的 tiers/quota 调用 `drawSample`。
- 项目名、搜索源名按上面修改。
- 保持用户/成员/资格/setup sentinel 不变（demo rater + 3 fake rater + arbitrator；全部 qualified；无停用）。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-base`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/demo/constants.ts packages/core/src/demo/seed-base.ts packages/core/test/demo-seed-base.test.ts
git commit -m "feat(demo): seed the headphone query set and sources"
```

---

### Task 3: R1 人工基线 + 黄金题/校准 + 指标基线

**Files:**
- Modify: `packages/core/src/demo/seed-rounds.ts`
- Modify: `packages/core/test/demo-seed-rounds.test.ts`
- Create: `packages/core/test/demo-seed-metrics.test.ts`

**Interfaces:**
- `seedDemoRounds(db: Database): Promise<void>` 仍为唯一入口；本任务内部先实现 `seedRound1` 与 `seedGoldenAndLlm`，`seedDemoRounds` 暂时只调用它们。
- 复用 `persistQueryResults`、`batchInChunks`、`RoundWrites`、`accumulateAgreement`、`accumulateArbitration`。
- `accumulateArbitration` 增加显式终裁 grade 参数（不要再按 hash 选 gradeA/gradeB）：
```ts
function accumulateArbitration(
  w: RoundWrites,
  pair: SeedPair,
  fingerprint: string,
  overruledAssignmentIds: string[],
  gradeA: number,
  gradeB: number,
  finalGrade: number,
  id: string,
): void
```
- `judgePairsHuman` 改为按 `DEMO_ROUND_PLANS.r1` 的 grade 写双人票：80 对双方同 grade；20 对第二票用 `differ(grade)`；每对最终 label grade 为 plan grade。
- R1 的 2 条 resample records 落在两个仲裁定稿对上，`overturned=0`；为 Task 6 的仲裁员 upheld_rate 提供数据。
- `seedGoldenAndLlm` 从 R1 active labels 取 20 题；mini 17/20、pro 19/20；κ/ECE/gate 由 items 计算（gate=1）。
- R1 的 10 个任务内黄金题写 `assignments(kind='golden', roundId=R1)` + `golden_results(context='in_task')`，9 对 1 错。

- [ ] **Step 1: 写 R1 失败测试**

```ts
it("seeds the 100-pair human baseline with two blind votes and arbitration", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);

  const round = (await db.select().from(evalRounds).where(eq(evalRounds.id, DEMO_ROUND_1_ID)))[0];
  expect(round.status).toBe("done");
  expect(JSON.parse(round.config).judging.mode).toBe("human");
  const pairs = await db.select().from(pairs).where(eq(pairs.roundId, DEMO_ROUND_1_ID));
  expect(pairs).toHaveLength(100);
  const initial = await db.select().from(assignments)
    .where(and(eq(assignments.roundId, DEMO_ROUND_1_ID), eq(assignments.kind, "initial")));
  expect(initial).toHaveLength(200);
  const human = await db.select().from(judgments).where(eq(judgments.source, "human"));
  expect(human.filter((j) => pairs.some((p) => p.id === j.pairId))).toHaveLength(200);
  const arbs = await db.select().from(arbitrations);
  expect(arbs.filter((a) => pairs.some((p) => p.id === a.pairId))).toHaveLength(20);
  const labels = await db.select().from(goldLabels)
    .where(and(eq(goldLabels.projectId, DEMO_PROJECT_ID), eq(goldLabels.active, 1)));
  const r1Labels = labels.filter((l) => pairs.some((p) => p.queryId === l.queryId && p.productId === l.productId));
  expect(r1Labels).toHaveLength(100);
  expect(r1Labels.filter((l) => l.source === "human")).toHaveLength(80);
  expect(r1Labels.filter((l) => l.source === "arbitration")).toHaveLength(20);
  const golden = await db.select().from(goldenTasks);
  expect(golden).toHaveLength(20);
  const runs = await db.select().from(llmCalibrationRuns);
  expect(runs).toHaveLength(2);
  expect(runs.every((r) => r.status === "done" && r.confidenceGate === 1)).toBe(true);
  const items = await db.select().from(llmCalibrationItems);
  expect(items).toHaveLength(40);
});
```

在 `demo-seed-metrics.test.ts` 写 R1 目标：

```ts
const res = await app.request(`${BASE}/api/rounds/${DEMO_ROUND_1_ID}/metrics?k=10`, { headers: { cookie } }, env as Env);
const body = await res.json<{ overall: { ndcg: Record<string, number>; precision: Record<string, number>; mrr: Record<string, number> } }>();
expect(Math.abs(body.overall.ndcg["10"] - 0.612)).toBeLessThanOrEqual(0.002);
expect(Math.abs(body.overall.precision["10"] - 0.74)).toBeLessThanOrEqual(0.002);
expect(Math.abs(body.overall.mrr["10"] - 0.69)).toBeLessThanOrEqual(0.002);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-rounds demo-seed-metrics`
Expected: FAIL — old 5-round seed / no 100-pair R1 / metrics target mismatch.

- [ ] **Step 3: Implement R1 + golden/calibration + resample records**

- 用 R1 plan 的 100 个 rank item 调 `persistQueryResults(..., humanVotesRequired=2)`。
- 按 plan grade 写 200 human judgments；20 个 disagreement 用 `accumulateArbitration` 写终裁 label，其余 `accumulateAgreement`。
- 写 2 条 R1 resample assignments/judgments/records（no overturn；`resampleRecords` 加入 `RoundWrites` 和 `flushRoundWrites`）。
- 从 R1 active labels 抽 20 题写 golden tasks；两个 calibration run 用 17/20、19/20 的 items 计算 κ/ECE/gate。
- 写 R1 的 10 个 golden assignments/results（9 correct）。
- 调整 fixture 的 R1 rank/grade，使 metrics 达到目标；若无法同时满足，按 spec §7.6 的容差/优先级记录裁决，并在测试里使用实际目标。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-rounds demo-seed-metrics`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/demo/seed-rounds.ts packages/core/test/demo-seed-rounds.test.ts packages/core/test/demo-seed-metrics.test.ts
git commit -m "feat(demo): seed the 100-pair human baseline and AI calibration"
```

---

### Task 4: R2 AI + 人、R3 AI 双评与复用

**Files:**
- Modify: `packages/core/src/demo/seed-rounds.ts`
- Modify: `packages/core/test/demo-seed-rounds.test.ts`
- Modify: `packages/core/test/demo-seed-metrics.test.ts`

**Interfaces:**
- `seedDemoRounds` 依次调用 `seedRound1`, `seedGoldenAndLlm`, `seedRound2`, `seedRound3`。
- R2 config: `{ top_n: 10, judging: { mode: "human_llm", llm_config_ids: [DEMO_LLM_CONFIG_ID] } }`；R3 config: `{ top_n: 10, judging: { mode: "llm_panel", llm_config_ids: [DEMO_LLM_CONFIG_ID, DEMO_LLM_CONFIG_PRO_ID] } }`。
- R2/R3 的 `querySetId=DEMO_QUERY_SET_BENCHMARK_ID`、`searchSourceId="demo-ss-es"`；每轮 10 条 fetch job success。
- R2 30 fresh：30 human assignments + 30 LLM judgments；24 human_llm labels + 6 arbitration labels。R3 20 fresh：40 LLM judgments；16 llm labels + 4 arbitration labels。
- 复用由 `detectReuse` 产生；R2 70、R3 80。不得手写 reused 判定。
- R2/R3 的 `accumulateArbitration` 使用 plan grade 作为终裁。

- [ ] **Step 1: 写 R2/R3 失败测试**

```ts
it("seeds R2 human+AI and R3 AI panel with natural reuse", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);

  for (const [roundId, mode, reused, fresh] of [
    [DEMO_ROUND_2_ID, "human_llm", 70, 30],
    [DEMO_ROUND_3_ID, "llm_panel", 80, 20],
  ] as const) {
    const round = (await db.select().from(evalRounds).where(eq(evalRounds.id, roundId)))[0];
    expect(round.status).toBe("done");
    expect(JSON.parse(round.config).judging.mode).toBe(mode);
    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
    expect(roundPairs).toHaveLength(100);
    expect(roundPairs.filter((p) => p.reuseFlag === 1)).toHaveLength(reused);
    expect(roundPairs.filter((p) => p.reuseFlag === 0 && p.status === "finalized")).toHaveLength(fresh);
    const reusedJudgments = await db.select().from(judgments)
      .innerJoin(pairs, eq(judgments.pairId, pairs.id))
      .where(and(eq(pairs.roundId, roundId), eq(judgments.source, "reused")));
    expect(reusedJudgments).toHaveLength(reused);
  }

  const r2 = await db.select().from(goldLabels)
    .where(and(eq(goldLabels.projectId, DEMO_PROJECT_ID), eq(goldLabels.active, 1)));
  expect(r2.filter((l) => l.source === "human_llm")).toHaveLength(24);
  const r2Arb = await db.select().from(arbitrations)
    .innerJoin(pairs, eq(arbitrations.pairId, pairs.id))
    .where(eq(pairs.roundId, DEMO_ROUND_2_ID));
  expect(r2Arb).toHaveLength(6);

  const r3 = await db.select().from(goldLabels)
    .where(and(eq(goldLabels.projectId, DEMO_PROJECT_ID), eq(goldLabels.active, 1)));
  expect(r3.filter((l) => l.source === "llm")).toHaveLength(16);
  const r3Arb = await db.select().from(arbitrations)
    .innerJoin(pairs, eq(arbitrations.pairId, pairs.id))
    .where(eq(pairs.roundId, DEMO_ROUND_3_ID));
  expect(r3Arb).toHaveLength(4);

  const jobs = await db.select().from(llmJobs);
  expect(jobs.filter((j) => j.roundId === DEMO_ROUND_2_ID)).toHaveLength(30);
  expect(jobs.filter((j) => j.roundId === DEMO_ROUND_3_ID)).toHaveLength(40);
  const fetch = await db.select().from(fetchJobs);
  expect(fetch.filter((j) => j.roundId === DEMO_ROUND_2_ID && j.status === "success")).toHaveLength(10);
  expect(fetch.filter((j) => j.roundId === DEMO_ROUND_3_ID && j.status === "success")).toHaveLength(10);
});
```

在 metrics test 追加 R2/R3 目标与 compare：

```ts
const r2 = await getMetrics(DEMO_ROUND_2_ID);
expect(Math.abs(r2.overall.ndcg["10"] - 0.658)).toBeLessThanOrEqual(0.002);
expect(Math.abs(r2.overall.precision["10"] - 0.81)).toBeLessThanOrEqual(0.002);
expect(Math.abs(r2.overall.mrr["10"] - 0.72)).toBeLessThanOrEqual(0.002);
const r3 = await getMetrics(DEMO_ROUND_3_ID);
expect(r3.overall.ndcg["10"]).toBeGreaterThan(r2.overall.ndcg["10"]);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-rounds demo-seed-metrics`
Expected: FAIL — R2/R3 missing.

- [ ] **Step 3: Implement R2/R3**

- 用 plan ranks/grade 调 `persistQueryResults`，R2 `humanVotesRequired=1`，R3 `humanVotesRequired=0`。
- 调 `detectReuse`；只对 fresh pairs 写 R2 人票/AI 票或 R3 双 AI 票；用 plan grade 做一致票，`differ(grade)` 做分歧票，仲裁终裁 plan grade。
- R2 写 30 个 LLM judgments + 30 个 llm_jobs；R3 写 40 个 LLM judgments + 40 个 llm_jobs。
- R2/R3 的 searchSourceId + 10 条 fetch_jobs success。
- 调整 R2/R3 fixture 让指标达到目标。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-rounds demo-seed-metrics`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/demo/seed-rounds.ts packages/core/test/demo-seed-rounds.test.ts packages/core/test/demo-seed-metrics.test.ts
git commit -m "feat(demo): seed AI+human and AI panel rounds with reuse"
```

---

### Task 5: R4/R5 级联路由与复用

**Files:**
- Modify: `packages/core/src/demo/seed-rounds.ts`
- Modify: `packages/core/test/demo-seed-cascade.test.ts`
- Modify: `packages/core/test/demo-seed-metrics.test.ts`

**Interfaces:**
- `seedDemoRounds` 增加 `seedRound4`, `seedRound5`。
- `seedCascadeRound` 用 plan ranks；R4 `/ R5` config:
```ts
{
  top_n: 10,
  judging: {
    mode: "llm_cascade",
    llm_config_ids: [DEMO_LLM_CONFIG_ID, DEMO_LLM_CONFIG_PRO_ID],
    routing: {
      confidence_threshold: 0.8,
      audit_ratio: 0.1,
      confidence_trigger: true,
      new_category_ratio: 0,
      slice_categories: [DEMO_SLICE_CATEGORY],
    },
  },
}
```
- `RoundWrites` 已含 routings/jobs；`llmCascadeRoutings` 只对 fresh pairs 写。
- R4: 30 reused / 70 fresh; 49 finalize_single / 21 escalate；triggers slice 10 / confidence 4 / audit 7；R5: 40/60; 42/18; slice 10 / confidence 2 / audit 6。
- R4 status done；R5 status arbitrating，1 个 escalated pair 无 active label、pair status arbitration。
- R4/R5 的 `querySetId`、`searchSourceId="demo-ss-es"`、10 条 fetch success。

- [ ] **Step 1: 写路由失败测试**

```ts
it("seeds R4/R5 cascade routing with truthful triggers", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);

  for (const [roundId, status, reused, single, escalated, triggers] of [
    [DEMO_ROUND_4_ID, "done", 30, 49, 21, { slice: 10, confidence: 4, audit: 7 }],
    [DEMO_ROUND_5_ID, "arbitrating", 40, 42, 18, { slice: 10, confidence: 2, audit: 6 }],
  ] as const) {
    const round = (await db.select().from(evalRounds).where(eq(evalRounds.id, roundId)))[0];
    expect(round.status).toBe(status);
    const config = JSON.parse(round.config);
    expect(config.judging.mode).toBe("llm_cascade");
    expect(config.judging.routing.slice_categories).toEqual([DEMO_SLICE_CATEGORY]);
    expect(config.judging.routing.new_category_ratio).toBe(0);
    expect(round.querySetId).toBe(DEMO_QUERY_SET_BENCHMARK_ID);
    const roundPairs = await db.select().from(pairs).where(eq(pairs.roundId, roundId));
    expect(roundPairs).toHaveLength(100);
    expect(roundPairs.filter((p) => p.reuseFlag === 1)).toHaveLength(reused);
    const routings = await db.select().from(llmCascadeRoutings).where(eq(llmCascadeRoutings.roundId, roundId));
    expect(routings).toHaveLength(single + escalated);
    expect(routings.filter((r) => r.decision === "finalize_single")).toHaveLength(single);
    expect(routings.filter((r) => r.decision === "escalate")).toHaveLength(escalated);
    const triggerCounts = { slice: 0, confidence: 0, audit: 0 };
    for (const routing of routings) {
      for (const trigger of JSON.parse(routing.triggers) as string[]) {
        triggerCounts[trigger as keyof typeof triggerCounts] += 1;
      }
    }
    expect(triggerCounts).toEqual(triggers);
  }

  const pending = await db.select().from(pairs)
    .where(and(eq(pairs.roundId, DEMO_ROUND_5_ID), eq(pairs.status, "arbitration")));
  expect(pending).toHaveLength(1);
  const pendingVotes = await db.select().from(judgments)
    .where(and(eq(judgments.pairId, pending[0].id), eq(judgments.source, "llm")));
  expect(pendingVotes).toHaveLength(2);
  expect(pendingVotes[0].grade).not.toBe(pendingVotes[1].grade);

  const slicePairs = await db.select({ pair: pairs, snapshot: productSnapshots })
    .from(pairs)
    .innerJoin(productSnapshots, eq(pairs.snapshotId, productSnapshots.id))
    .where(and(eq(pairs.roundId, DEMO_ROUND_4_ID), eq(productSnapshots.category, DEMO_SLICE_CATEGORY)));
  expect(slicePairs).toHaveLength(10);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-cascade`
Expected: FAIL — R4/R5 missing or wrong counts.

- [ ] **Step 3: Implement R4/R5**

- 用 plan ranks 调 `persistQueryResults(..., humanVotesRequired=0)`，然后 `detectReuse`。
- 对每个 fresh pair 写 primary LLM judgment/job；按 plan 标记 49/42 个 `finalize_single`，其余 `escalate`。
- 触发分配：查询 #9 的 10 个儿童耳机 fresh pairs 全部 `slice`；其余 confidence/audit 数量按 Global Constraints；每行只写一个 trigger。
- 单票写 label；升级一致写 label；升级分歧：R4 全部仲裁定稿（3 个），R5 留 1 个 pending，其余一致/仲裁。R4 的 3 个 disagreement 用 `accumulateArbitration` 终裁 plan grade。
- R4/R5 的 `token_savings` 和 `second_vote_agreement_rate` 由 rows 自然成立；不要手写 report。
- 写 search source + fetch jobs；R5 status arbitrating。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-cascade`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/demo/seed-rounds.ts packages/core/test/demo-seed-cascade.test.ts
git commit -m "feat(demo): seed cascade routing rounds"
```

---

### Task 6: 审计重评、待提交审计任务与 R5 黄金题

**Files:**
- Modify: `packages/core/src/demo/seed-rounds.ts`
- Modify: `packages/core/test/demo-seed-cascade.test.ts`
- Modify: `packages/core/test/demo-seed-metrics.test.ts`

**Interfaces:**
- `RoundWrites` 增加 `resampleRecords: (typeof resampleRecords.$inferInsert)[]`；`flushRoundWrites` 追加 insert。
- 新增内部 helper：
```ts
function accumulateResample(
  w: RoundWrites,
  pair: SeedPair,
  assignment: typeof assignments.$inferInsert,
  originalGrade: number,
  regrade: number,
  id: string,
): void
```
  - 写 resample judgment + resampleRecords；
  - `overturned = regrade !== originalGrade ? 1 : 0`；
  - 若 overturned，pair 回 arbitration，写 arbitration + v2 label（active v1 置 0）——由 Task 6 的显式 arbitration helper 完成。
- R4：3 条 records（1 overturned + 2 no）；R5：2 条 records（0 overturned）+ 4 个 `kind="resample"`、status=`assigned`、userId=`DEMO_RATER_USER_ID` 的 pending assignments。
- R5 的 6 个 golden assignments/results（6/6）；R4 的 6 个（6/6）。
- R1/R2 的 golden 结果已在 Task 3/4；R1 2 条 no-overturn records 已在 Task 3。

- [ ] **Step 1: 写审计失败测试**

```ts
it("seeds audit resamples, one corrected overturn, and claimable R5 audits", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);

  const r4Records = await db.select().from(resampleRecords).where(eq(resampleRecords.roundId, DEMO_ROUND_4_ID));
  expect(r4Records).toHaveLength(3);
  expect(r4Records.filter((r) => r.overturned === 1)).toHaveLength(1);
  const overturn = r4Records.find((r) => r.overturned === 1)!;
  const overturnPair = (await db.select().from(pairs).where(eq(pairs.id, overturn.pairId)))[0];
  expect(overturnPair.status).toBe("finalized");
  const active = await db.select().from(goldLabels)
    .where(and(eq(goldLabels.queryId, overturnPair.queryId), eq(goldLabels.productId, overturnPair.productId), eq(goldLabels.active, 1)));
  expect(active).toHaveLength(1);
  expect(active[0].version).toBe(2);
  expect(active[0].source).toBe("arbitration");

  const r5Records = await db.select().from(resampleRecords).where(eq(resampleRecords.roundId, DEMO_ROUND_5_ID));
  expect(r5Records).toHaveLength(2);
  expect(r5Records.every((r) => r.overturned === 0)).toBe(true);
  const pendingAudits = await db.select().from(assignments)
    .where(and(eq(assignments.userId, DEMO_RATER_USER_ID), eq(assignments.kind, "resample"), eq(assignments.status, "assigned")));
  expect(pendingAudits).toHaveLength(4);
  for (const a of pendingAudits) {
    expect(await db.select().from(resampleRecords).where(eq(resampleRecords.pairId, a.pairId!))).toHaveLength(0);
  }

  const golden = await db.select().from(goldenResults);
  expect(golden.filter((g) => g.context === "in_task")).toHaveLength(30);
  expect(golden.filter((g) => g.correct === 1)).toHaveLength(29);
});
```

加 API 领取断言：

```ts
const login = await loginDemoRater();
const res = await app.request(`${BASE}/api/projects/${DEMO_PROJECT_ID}/tasks/next`, { headers: { cookie: login } }, env as Env);
expect(res.status).toBe(200);
const body = await res.json<{ task: { assignment_id: string } | null }>();
expect(body.task).not.toBeNull();
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-cascade`
Expected: FAIL — no resample records/golden results/pending audits.

- [ ] **Step 3: Implement resample + golden results**

- 写 R4 3 个 resample assignments/judgments/records；overturn 对走显式 arbitration/v2 label；2 个 no-overturn 保持 label。
- 写 R5 2 个 no-overturn records；4 个 pending assignments 指向 4 个没有 record 的 finalized fresh pairs，`status:"assigned"`、`userId: DEMO_RATER_USER_ID`。
- 补齐 R2/R4/R5 的 golden assignments/results；R1 的 10 个已在 Task 3。总计 R1 10（9 对）、R2 8、R4 6、R5 6；`goldenTasks.useCount` 随结果累加。
- 不要 seed 停用/资格变化。
- 调整 metrics test：R4 `coverage.resample_overturns=1`，R5=0；R4/R5 指标目标。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-cascade demo-seed-metrics`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/demo/seed-rounds.ts packages/core/test/demo-seed-cascade.test.ts packages/core/test/demo-seed-metrics.test.ts
git commit -m "feat(demo): seed audit resamples and in-task golden probes"
```

---

### Task 7: R6 失效草稿、API 验收与文档

**Files:**
- Modify: `packages/core/src/demo/seed-rounds.ts`
- Create: `packages/core/test/demo-seed-invalidations.test.ts`
- Modify: `packages/core/test/demo-seed-metrics.test.ts`
- Modify: `packages/core/test/dashboard.test.ts`（只更新新种子下的旧字段期望；模式化字段由 companion workbench plan 扩展）
- Modify: `README.md`
- Modify: `CHANGELOG.md`

**Interfaces:**
- `seedDemoRounds` 末尾调用 `seedRound6`，R6 `status="draft"`、`querySetId`、`searchSourceId="demo-ss-es"`、10 条 fetch success。
- R6 100 pairs = 95 reused + 5 invalidated；无 pending。
- 5 个 invalidated 的 `snapshot` 来自 plan 的 5 个 override；`prevGrade/prevFingerprint` 指向 R5 active label；当前指纹不同；上一快照在 R5。
- R6 config cascade + 2 configs；不 seed llm_jobs。
- 修复所有 demo 相关测试；README demo 段改为 6 轮/10 查询/100 对/失效队列；CHANGELOG Unreleased。

- [ ] **Step 1: 写 R6 失败测试**

```ts
it("seeds the final draft with 95 reused and 5 invalidated pairs", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);
  const round = (await db.select().from(evalRounds).where(eq(evalRounds.id, DEMO_ROUND_6_ID)))[0];
  expect(round.status).toBe("draft");
  expect(round.querySetId).toBe(DEMO_QUERY_SET_BENCHMARK_ID);
  expect(round.searchSourceId).toBe("demo-ss-es");
  const pairs6 = await db.select().from(pairs).where(eq(pairs.roundId, DEMO_ROUND_6_ID));
  expect(pairs6).toHaveLength(100);
  expect(pairs6.filter((p) => p.reuseFlag === 1)).toHaveLength(95);
  expect(pairs6.filter((p) => p.status === "invalidated")).toHaveLength(5);
  expect(pairs6.filter((p) => p.status === "pending")).toHaveLength(0);
  const fetch = await db.select().from(fetchJobs).where(eq(fetchJobs.roundId, DEMO_ROUND_6_ID));
  expect(fetch.filter((j) => j.status === "success")).toHaveLength(10);
});

it("serves 5 invalidations with diffs against R5", async () => {
  // loginDemoAdmin(); GET /api/rounds/:id/invalidations
  // expect items.length 5; every changed_fields includes title or price;
  // every previous_snapshot.round_id === DEMO_ROUND_5_ID.
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @queryjudge/core test -- demo-seed-invalidations`
Expected: FAIL — R6 missing.

- [ ] **Step 3: Implement R6 + API/docs**

- 用 plan R6 ranks（95 same + 5 snapshot overrides）调 `persistQueryResults`，再 `detectReuse`；95 finalized/reused，5 invalidated。
- 验证 5 个 invalidated 的 `prevGrade/prevFingerprint` 来自 R5 active label；不写 pending。
- 写 R6 round config 与 fetch jobs；不写 llm_jobs。
- 更新 `dashboard.test.ts` 的旧种子期望：`rounds` 6 条、focus R5、`health.routing.total=100`、`escalated=18`、`rate≈0.18`、`token_savings≈0.42`、`golden={served:6,correct:6,accuracy:1}`；把“double-judged round”用例从 R3（panel，无人工双票）改为 R1（human），断言 `agreement.judged=100`。模式化字段留给 companion workbench plan。
- 更新 `demo-seed-metrics.test.ts` 的完整验收：
  - `GET /api/rounds/${DEMO_ROUND_5_ID}/routing-report` → total 100, single 42, escalated 18, token_savings 0.42, triggers exact；
  - R4 report → 49/21, 0.49；
  - query set `referenced_rounds=6`；
  - calibrations 2 done gate 1；
  - performance 三个视角非空；
  - `GET /api/rounds/${DEMO_ROUND_6_ID}/progress` → reused 95, invalidated_pending 5。
- README/CHANGELOG 更新。
- 运行全量 core tests 并修到绿。

- [ ] **Step 4: Run full suite**

Run: `pnpm --filter @queryjudge/core test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/demo/seed-rounds.ts packages/core/test/demo-seed-invalidations.test.ts packages/core/test/demo-seed-metrics.test.ts README.md CHANGELOG.md
git commit -m "feat(demo): seed final invalidation draft and document the dataset"
```

---

## Self-Review

- **Spec coverage:** fixtures/6 rounds/reuse/routing/slice/resample/golden/invalidations/metrics/docs are each owned by a task. The dashboards/health cards are in the companion workbench plan.
- **Step scan:** every step has a concrete command/assertion; product titles/rank values are left to the builder per spec §10, while the invariant tests pin counts and categories.
- **Type consistency:** `DEMO_ROUND_PLANS`, `DemoRankItem`, `DEMO_ROUND_6_ID`, `DEMO_SLICE_CATEGORY`, `accumulateArbitration(..., finalGrade, ...)`, `resampleRecords` writes are named once and reused.
- **Review Focus:** the six failure modes are each pinned by a test in the owning task.
- **Proportion:** no full fixture corpus or report payloads are transcribed; tests carry exact values.
