# M5 指标报表 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 轮次级搜索质量指标上线：NDCG@5/10/20（默认指数增益 2^rel−1，可配线性）、Precision@k、MRR，支持 query 频次加权与类目/query 类型下钻；两轮次版本对比（逐 query 升降榜）；覆盖率报表（复用/双评/仲裁占比）；全部指标可从判定明细复算并支持钻取追溯。

**Architecture:** 纯函数指标计算服务（`judging/metrics.ts`，轮次内 finalized pair 的"终判分"按优先级 仲裁(最新)>复用>双评一致 解析）+ 三个只读 API（metrics/compare/drill）+ 前端报表与对比视图。**不落 metric_reports 缓存表**——按需实时计算（"历史指标永远可复算"的最佳满足方式；轮次数据在翻案回流后仍可变，缓存反而引入失效复杂度；当前规模同步计算足够）。

**Tech Stack:** 同 M1-M4（Hono + Drizzle + D1 + vitest cloudflareTest；Vue 3 + Element Plus + vue-i18n）。

**Spec:** `docs/2026-11-25-search-relevance-evaluation-design.md`（§6.5 指标与报表、§7 metric_reports、§12 M5 出口标准）

## Global Constraints

- **终判分解析（每个 finalized pair 的指标分）**：该 pair 全部 judgments 中——有 source='arbitration' 取**最新一条**（翻案回流后再终裁的情况）；否则有 source='reused' 取其 grade；否则取 source='human' 的 grade（双评一致必然相等）。**source='resample' 永不参与指标**（审计专用）。
- **指标只计 status='finalized' 的 pair**；pending/rating/arbitration/invalidated 不参与。轮次任何状态都可查询指标（部分完成时按已定稿部分计算，响应含 `graded_pairs`/`total_pairs` 让调用方感知完整度）。
- **默认参数**：k 集合 `[5, 10, 20]`（query param `k=5,10` 可覆盖）；增益 `gain=exp`（2^grade−1）| `linear`（grade）；加权 `weight=frequency`（query.frequency，null→1）| `none`；相关性阈值（Precision/MRR 判定"相关"）默认 `max(1, levels−2)`（0-3 四级→2；0-1 两级→1），可用 `relevance_threshold` 参数覆盖。levels 从项目 grading_config 读。
- **NDCG 定义**：DCG@k = Σ_{rank≤k} gain(grade)/log2(rank+1)；IDCG = 同 pair 集按 grade 降序重排的 DCG；**IDCG=0 时 ndcg=0**（该 query 无相关商品可言，按 0 计并入均值）。
- **覆盖率**：finalized pair 按定稿来源分桶——`reused`（含豁免复用）、`human_agreed`、`arbitration`；`llm_confirmed` 恒 0（M7 预留）。另含 `resample_overturns`（该轮 resample_records 中 overturned=1 数）。
- **权限**：metrics/compare/drill 三个端点均 PM/admin；rater/arbitrator 403；跨租户 404（钻取含判定人姓名——这是 PM 视角的追溯能力，rater 间盲态不受影响）。
- 既有 M1-M4 测试不回退；Conventional Commits；TDD；前端文案全走语言包。

## Review Focus

1. **NDCG/Precision/MRR 手算锁定**：每个指标至少一个小样本手工算全值（非近似）断言——含 gain 两模式、k 截断（pair 数 < k）、IDCG=0。
2. **翻案后的指标正确性**：pair 经 双评→定稿→翻案→仲裁改判 后，指标反映仲裁新值；resample judgment 本身不改变指标。
3. **频次加权正确性**：frequency 相差悬殊的两个 query，加权均值确实偏向高频（手算锁定）；frequency 为 null 的 query 按 1 计。
4. **钻取追溯完整性**：响应中每个计入指标的 pair 都能在 drill 端点找到对应记录（final_grade 与 metrics 口径同源）；M5 出口标准"指标可回溯到判定明细"的直接验收。
5. **compare 的缺席语义**：query 只在其中一轮有定稿 pair 时该侧值为 null、delta 为 null，不静默按 0 计算。

---

### Task 1: 指标计算服务（纯函数 + 轮次聚合）

**Files:**
- Create: `packages/worker/src/judging/metrics.ts`
- Test: `packages/worker/test/metrics.test.ts`

**Interfaces:**
- Consumes: `src/db/schema-judging.ts`（pairs/judgments/queries/eval_rounds）、`src/judging/grading.ts`（parseLevels）
- Produces:
  ```ts
  export interface MetricOptions { ks: number[]; gain: 'exp' | 'linear'; weight: 'frequency' | 'none'; relevanceThreshold: number; }
  export interface QueryMetric { queryId: string; queryText: string; category: string | null; queryType: string | null; weight: number; gradedPairs: number; ndcg: Record<number, number>; precision: Record<number, number>; mrr: Record<number, number>; }
  export interface PairGrade { pairId: string; queryId: string; rank: number; grade: number; source: 'human_agreed' | 'arbitration' | 'reused'; }
  export async function resolveRoundGrades(db: DrizzleDb, roundId: string): Promise<PairGrade[]>; // 终判分解析，见 Global Constraints
  export function computeMetrics(grades: PairGrade[], queryMeta: Map<string, { text, category, queryType, frequency }>, opts: MetricOptions): { perQuery: QueryMetric[]; overall: { ndcg: Record<number, number|null>; precision: Record<number, number|null>; mrr: Record<number, number|null> }; byCategory: Record<string, { queries: number; ndcg: Record<number, number|null> }>; byQueryType: 同上 };
  // 纯函数部分（dcg/ndcg/precision/mrr 单 query 计算）导出以便单测
  ```
- 均值口径：overall = perQuery 按 weight 加权算术平均（某 k 下无贡献 query → 该 k 为 null）；byCategory/byQueryType 只对 category/queryType 非 null 的 query 分桶、同口径加权；null 桶 key 用 `"(none)"` 不建。

- [ ] **Step 1: 写失败测试**：手算锁定 fixtures——①3 商品 query（rank1 grade3, rank2 grade0, rank3 grade2）两 gain 模式 NDCG@3 手算值精确断言（toBeCloseTo 10 位）；②pair 数<k 的截断；③IDCG=0（全 grade0）→ ndcg=0；④precision@2/mrr@2 阈值语义（grade≥threshold 为相关，首相关位置倒数）；⑤终判分优先级（仲裁最新 > 复用 > 双评；resample 排除——构造四情形 pair）；⑥加权均值（两 query frequency 100 vs 1，ndcg 0.9 vs 0.1 → 加权 ≈ 0.892）。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add round metrics computation service`

---

### Task 2: 轮次指标 API + 覆盖率

**Files:**
- Create: `packages/worker/src/routes/metrics.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/metrics-api.test.ts`

**Interfaces:**
- Consumes: Task 1 `resolveRoundGrades`/`computeMetrics`
- Produces: `GET /api/rounds/:id/metrics?k=5,10,20&gain=exp&weight=frequency&relevance_threshold=2`（PM/admin）→ `{ round_id, status, graded_pairs, total_pairs, ks, gain, weight, relevance_threshold, overall: { ndcg, precision, mrr }, by_category, by_query_type, coverage: { reused, human_agreed, arbitration, llm_confirmed, resample_overturns } }`；参数非法 400（k 非正整数/gain|weight 枚举外）。
- 覆盖率来源：轮次内 finalized pair 的定稿来源计数（与 resolveRoundGrades 的 source 同口径）+ resample_records（round_id 匹配）overturned=1 计数。

- [ ] **Step 1: 写失败测试**：完整轮次 fixture（双评一致 + 仲裁 + 复用三种定稿来源混合）→ overall 与 coverage 计数正确；weight/gain/k 参数生效与非法 400；空轮次（无 finalized）→ overall 全 null、coverage 全 0；部分完成轮次 graded_pairs<total_pairs；rater 403；跨租户 404。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add round metrics API with coverage report`

---

### Task 3: 版本对比 API

**Files:**
- Modify: `packages/worker/src/routes/metrics.ts`
- Test: `packages/worker/test/metrics-api.test.ts`（追加）

**Interfaces:**
- Consumes: Task 1/2
- Produces: `GET /api/rounds/:a/compare/:b?k=10`（PM/admin；两轮次必须同项目否则 404）→ `{ a: { round_id, name, overall_ndcg_at_k }, b: {...}, shared_queries: number, per_query: [{ query_id, query_text, a: number|null, b: number|null, delta: number|null }] }`——per_query 含两轮定稿 query 的并集，delta = b−a；排序：delta 非 null 者按 delta 降序（升幅榜在前、降幅榜在尾），delta null 者按 query_text 排尾。
- k 单值（默认 10）；两轮各自指标按各自 finalized pair 计算（复用 M3 语义：同 query 两轮商品集可不同——NDCG 各自可算，delta 语义为"该 query 的搜索质量变化"，文档注明）。

- [ ] **Step 1: 写失败测试**：两轮 fixture（部分 query 共有且分数变化、部分仅一侧有）→ 排序正确（升>降>null）、缺席侧 null（Review Focus 5）；跨项目轮次 404；k 参数生效。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add round comparison API`

---

### Task 4: 判定钻取 API

**Files:**
- Modify: `packages/worker/src/routes/metrics.ts`
- Test: `packages/worker/test/metrics-api.test.ts`（追加）

**Interfaces:**
- Produces: `GET /api/rounds/:id/queries/:queryId/judgments`（PM/admin）→ `{ query: { id, text, category, query_type, frequency }, pairs: [{ pair_id, rank, product: { product_id, title, category, image_url, price, attrs }, final_grade, final_source, judgments: [{ source, grade, reason, judge_name: string|null, created_at }], resample: { original_grade, regrade, overturned } | null }] }`——pairs 按 rank 升序，含该 query 本轮**全部** pair（未 finalized 的 final_grade=null 一并返回，保证"从指标钻取"时能看到完整 ranked list）；judge_name 经 judge_id join users（null for reused）。
- final_grade/final_source 必须与 Task 1 `resolveRoundGrades` 同源（复用同一解析函数，禁止第二份实现）。

- [ ] **Step 1: 写失败测试**：追溯完整性（Review Focus 4——metrics 计入的每 pair 在 drill 中出现且 final_grade 一致）；未 finalized pair 的 null 呈现；翻案 pair 的 resample 记录挂载；judge_name 解析（human/arbitration 有姓名、reused 为 null）；rater 403；他轮 pair 不混入。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add judgment drill-down API`

---

### Task 5: 前端——轮次报表视图

**Files:**
- Create: `packages/web/src/components/RoundReport.vue`
- Modify: `packages/web/src/pages/RoundDetailPage.vue`、`packages/web/src/locales/zh-CN.ts`

**Interfaces:**
- Consumes: Task 2 API
- Produces: 轮次详情页新增"指标报表"区（PM/admin 可见，复用 QC 面板的角色门控模式；非 draft 轮次显示）：指标卡组（NDCG@5/10/20、Precision@k、MRR——卡片含 k 切换、gain/weight 切换控件触发重新拉取）、覆盖率条（复用/双评一致/仲裁占比 + 翻案数）、类目/query 类型下钻表（每行 NDCG@10）；部分完成轮次显示"按已定稿 X/Y 计算"提示。

- [ ] **Step 1: 实现**（无单测要求；文案全走 `page.roundDetail.report.*`）
- [ ] **Step 2: 验证** `pnpm -r test` 绿 + `pnpm --filter web build` 绿
- [ ] **Step 3: 提交** — `feat: add round metrics report view`

---

### Task 6: 前端——版本对比 + 判定钻取

**Files:**
- Create: `packages/web/src/components/RoundCompare.vue`、`packages/web/src/components/JudgmentDrilldown.vue`
- Modify: `packages/web/src/pages/RoundDetailPage.vue`、`packages/web/src/locales/zh-CN.ts`

**Interfaces:**
- Consumes: Task 3/4 API
- Produces: 版本对比区（选择本项目另一轮次 → 并排 overall 对比卡 + 升降榜表格：query、A 值、B 值、delta（升绿降红）、点击行打开钻取）；钻取对话框（该 query 本轮完整 ranked list：rank、商品摘要、终判分+来源徽标、判定明细行（来源/分/理由/判定人/时间）、翻案记录）；钻取也可从 Task 5 报表的 query 行进入。

- [ ] **Step 1: 实现**
- [ ] **Step 2: 验证** 测试绿 + build 绿
- [ ] **Step 3: 提交** — `feat: add round comparison and judgment drilldown UI`

---

### Task 7: 端到端走查 + 文档

**Files:**
- Modify: `README.md`（M5 功能节：指标定义与口径、版本对比、覆盖率、钻取追溯、默认参数）

**Interfaces:**
- Produces: 走查证据——构造两轮（R1 全评 + R2 部分复用/部分改判）→ metrics 响应与**独立手算**核对（至少 NDCG@10 与 coverage）→ compare 升降榜与手算 delta 核对 → drill 追溯链路（指标数字→query→pair→判定行）→ 翻案后指标变化的复算验证（Review Focus 2）。

- [ ] **Step 1: 走查**（curl/脚本 + 证据存档 `.superpowers/sdd/.../walkthrough/`）
- [ ] **Step 2: README + 提交** — `docs: add M5 metrics walkthrough evidence and readme`

---

## Self-Review 记录

- **Spec 覆盖**：§6.5 四条（轮次指标 T1/2、版本对比 T3、覆盖率 T2、钻取 T4）+ 出口标准"可回溯"（T4 + Review Focus 4）✅；§7 metric_reports 表 → 裁决不落表（计划头部已声明理由）；绩效报表属 M8 不在本计划。
- **类型一致性**：resolveRoundGrades/computeMetrics 签名与 T2/T3/T4 消费一致；drill 强制同源解析 ✅
- **Review Focus 落点**：1→T1 fixtures；2→T1 优先级测试 + T7 走查；3→T1 加权测试；4→T4 测试；5→T3 测试 ✅
- **已知限制**：compare 的 delta 跨商品集语义已注明；指标实时计算的规模假设（千级 pair）——若未来需要缓存再引入 metric_reports；byCategory/byQueryType 只加权 NDCG（Precision/MRR 下钻留待需要时）。
