# 运行台焦点、最近草稿与模式化健康卡实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 运行台焦点优先活动轮次（草稿不抢焦点），新增“最近草稿”入口；运行台首屏健康卡、深入分析质量卡与轮次详情 QC 卡按轮次模式切换一致率口径（级联第二票 / 人工双评 / AI 双评）。

**Architecture:** 后端只扩展现有 dashboard aggregate：焦点排序改优先级，健康聚合增加第二票与双 LLM 票字段；不新增端点。前端用同一 `mode → 一致率口径` 映射驱动三处展示，避免三套标签。轮次详情复用现有 `/qc` 的 `llm` 块，QcPanel 接收 `mode` prop。

**Tech Stack:** TypeScript, Hono, Vue 3, Pinia, Vue Router, Vitest, Element Plus, `@queryjudge/core`。

**Spec:** `docs/superpowers/specs/2026-12-10-demo-data-redesign-design.md`

## Global Constraints

- 不新增 API 端点；只扩展 `GET /api/projects/:id/dashboard` 的响应字段。
- 焦点优先级：`rating / arbitrating / collecting` 最新 → `draft` 最新 → 其余最新。时间相同用 id 平局。
- 最近草稿卡只在 `canManage` 显示；数据来自 `rounds[].pairCounts`，不额外请求 progress。
- 模式映射：
  - `llm_cascade` → 第二票一致率 + 第二票 Kappa；
  - `human` / `human_llm` → 人工双评一致率 + 人工 Kappa；
  - `llm_panel` → AI 双评一致率 + AI 双评 Kappa。
- 数据不足显示“样本不足”，不显示 0；人机轮 R2 的人工双评一致率允许为“样本不足”。
- 级联第二票口径来自双 `source='llm'` 票；单票定稿不入分母。
- 所有新文案进 `packages/web/src/locales/zh-CN.ts`；不新增语言文件。
- 测试命令：`pnpm --filter @queryjudge/core test -- dashboard`、`pnpm --filter web test -- dashboard`、`pnpm --filter web test -- QcPanel`、`pnpm --filter web test -- roundDetail`；全量 `pnpm --filter @queryjudge/core test`、`pnpm --filter web test`、`pnpm --filter web build`。

## Review Focus

1. **草稿抢焦点**：R6 最新 draft 不能让 `pickDashboardFocus` 返回它；活动轮次必须优先。
2. **null 与 0**：cascade 无第二票、human_llm 无人工双票、panel 无双 AI 票时显示“样本不足”，不能渲染 0%。
3. **模式错配**：级联卡不能继续读 `health.agreement`；人工卡不能读 `routing`；AI 双评卡不能读人工 Kappa。
4. **最近草稿卡**：不能把 `pairCounts.finalized` 说成“复用”；文案是“已定稿”；失效数来自 `pairCounts.invalidated`。
5. **tab query 越权**：rater 访问 `?tab=quality/metrics/routing` 必须回落 overview，不能通过 URL 打开管理面板。
6. **同模式同标签**：首屏、深入分析、轮次详情三处对同一模式必须显示同一标签/口径，避免“第二票一致率”和“双评一致率”混用。

---

### Task 1: 核心焦点优先级与健康聚合

**Files:**
- Modify: `packages/core/src/routes/dashboard.ts`
- Modify: `packages/core/src/dashboard/health.ts`
- Modify: `packages/core/src/routes/qc.ts`
- Test: `packages/core/test/dashboard.test.ts`

**Interfaces:**
- `pickDashboardFocus<T extends FocusCandidate>(rounds: readonly T[]): T | null` 新优先级：active (`rating`/`arbitrating`/`collecting`) → draft → newest。
- `DashboardHealth` 扩展：
```ts
interface DashboardHealth {
  agreement: { rate: number | null; agreed: number; judged: number };
  llm: {
    pairs: number;
    agreed: number;
    agreementRate: number | null;
    kappa: number | null;
  } | null;
  golden: { accuracy: number | null; correct: number; served: number };
  routing: {
    total: number;
    escalated: number;
    rate: number | null;
    token_savings: number | null;
    two_vote: number;
    second_vote_agreed: number;
    second_vote_agreement_rate: number | null;
  } | null;
}
```
- 导出 `llmGradePairs(db, roundId)`（从 `routes/qc.ts`）。
- `routingSummary(db, round, llmPairs)` 使用 `llmPairs` 填 `two_vote/second_vote_agreed/second_vote_agreement_rate`；保留原 total/escalated/rate/token。
- `computeDashboardHealth` 并行计算 `agreement`、`llm`、`golden`、`routing`；`llm.kappa` 用 `cohensKappa`。

- [ ] **Step 1: 写核心失败测试**

在 `packages/core/test/dashboard.test.ts` 更新/追加：

```ts
it("prefers active rounds over a newer draft, then draft over done", async () => {
  const db = createDb(env as Env);
  await seedDemoData(db, testPasswordHasher);
  const body = (await (await dashboard(adminCookie)).json()) as {
    rounds: Array<{ id: string; status: string }>;
    focus_round_id: string | null;
    health: {
      agreement: { rate: number | null; agreed: number; judged: number };
      llm: { pairs: number; agreed: number; agreementRate: number | null; kappa: number | null } | null;
      golden: { served: number; correct: number; accuracy: number | null };
      routing: {
        total: number; escalated: number; rate: number | null; token_savings: number | null;
        two_vote: number; second_vote_agreed: number; second_vote_agreement_rate: number | null;
      } | null;
    };
  };
  expect(body.rounds).toHaveLength(6);
  expect(body.focus_round_id).toBe(DEMO_ROUND_5_ID);
  expect(body.health.routing!.total).toBe(100);
  expect(body.health.routing!.escalated).toBe(18);
  expect(body.health.routing!.rate).toBeCloseTo(0.18);
  expect(body.health.routing!.token_savings).toBeCloseTo(0.42);
  expect(body.health.routing!.two_vote).toBe(18);
  expect(body.health.routing!.second_vote_agreed).toBe(17);
  expect(body.health.routing!.second_vote_agreement_rate).toBeCloseTo(17 / 18);
  expect(body.health.llm).toEqual({ pairs: 18, agreed: 17, agreementRate: 17 / 18, kappa: expect.any(Number) });
  expect(body.health.golden).toEqual({ served: 6, correct: 6, accuracy: 1 });
});

it("computes human agreement and LLM agreement from their own vote pairs", async () => {
  const db = createDb(env as Env);
  const human = (await db.select().from(evalRounds).where(eq(evalRounds.id, DEMO_ROUND_1_ID)))[0]!;
  const panel = (await db.select().from(evalRounds).where(eq(evalRounds.id, DEMO_ROUND_3_ID)))[0]!;
  const h = await computeDashboardHealth(db, human);
  const p = await computeDashboardHealth(db, panel);
  expect(h.agreement.judged).toBe(100);
  expect(h.agreement.rate).toBeCloseTo(0.8);
  expect(h.llm).toBeNull();
  expect(h.routing).toBeNull();
  expect(p.agreement.judged).toBe(0);
  expect(p.llm!.pairs).toBe(20);
  expect(p.llm!.agreementRate).toBeCloseTo(0.8);
  expect(p.routing).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @queryjudge/core test -- dashboard`
Expected: FAIL — 5 rounds/focus old/health lacks new fields.

- [ ] **Step 3: Implement focus + health aggregate**

- `pickDashboardFocus`:
```ts
const ACTIVE = new Set(["rating", "arbitrating", "collecting"]);
const active = rounds.filter((r) => ACTIVE.has(r.status)).sort(newestFirst);
const drafts = rounds.filter((r) => r.status === "draft").sort(newestFirst);
if (active.length) return active[0] ?? null;
if (drafts.length) return drafts[0] ?? null;
return [...rounds].sort(newestFirst)[0] ?? null;
```
- `routes/qc.ts` export `llmGradePairs`.
- `dashboard/health.ts` import `llmGradePairs` and `cohensKappa`; add fields; compute.
- `routingSummary` gets `llmPairs` and sets second-vote fields; for non-cascade returns null before using.
- `computeDashboardHealth` builds `llm` from pairs and kappa; pass to routing.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @queryjudge/core test -- dashboard`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/routes/dashboard.ts packages/core/src/dashboard/health.ts packages/core/src/routes/qc.ts packages/core/test/dashboard.test.ts
git commit -m "feat(dashboard): aggregate second-vote and LLM agreement health"
```

---

### Task 2: Web 焦点 fallback 与最近草稿卡

**Files:**
- Modify: `packages/web/src/utils/dashboard.ts`
- Modify: `packages/web/src/pages/DashboardPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/utils/dashboard.test.ts`
- Test: `packages/web/src/pages/dashboard.test.ts`

**Interfaces:**
- `pickFocusRound(rounds: RoundSummary[]): RoundSummary | null` 与 Task 1 同优先级。
- `DashboardPage` 新增：
```ts
const recentDraft = computed<RoundSummary | null>(...);
const recentDraftProgress = computed(() => recentDraft.value ? roundProgress(recentDraft.value) : { percent: 0, total: 0 });
function openDraft(roundId: string): void {
  void router.push(`/projects/${projectId.value}/rounds/${roundId}?tab=quality`);
}
```
- 草稿卡只在 `canManage` 且 `recentDraft && recentDraft.id !== focusRound?.id` 时渲染。
- 卡片类名 `dashboard-draft-card`；按钮文案 `继续编辑`；失效数文案 `{count} 个失效待确认`；定稿文案 `已定稿 {finalized} / {total} 对`。
- 焦点描述改为 `优先展示评定/仲裁/抓取中的轮次；没有时展示最近草稿，最后展示最近完成轮次`。

- [ ] **Step 1: 写失败的焦点/草稿测试**

`utils/dashboard.test.ts` 增加：

```ts
const DRAFT_NEW: RoundSummary = { id: "r-draft", name: "草稿", status: "draft", createdAt: "2026-12-09T00:00:00.000Z" };
const DRAFT_OLD: RoundSummary = { ...DRAFT_NEW, id: "r-draft-old", createdAt: "2026-12-05T00:00:00.000Z" };

it("prefers active over a newer draft and draft over done", () => {
  expect(pickFocusRound([DONE_NEW, DRAFT_NEW, IN_PROGRESS])?.id).toBe("r-live");
  expect(pickFocusRound([DONE_NEW, DRAFT_OLD, DRAFT_NEW])?.id).toBe("r-draft");
  expect(pickFocusRound([DONE_OLD, DONE_NEW])?.id).toBe("r-new");
});
```

`dashboard.test.ts` 的 `ROUNDS` 增加 `r3`：
```ts
{
  id: "r3", name: "第 3 轮 · 下一版召回", status: "draft",
  createdAt: "2026-12-09T00:00:00.000Z",
  pairCounts: { pending: 0, rating: 0, arbitration: 0, invalidated: 5, finalized: 95 },
  judging: { mode: "llm_cascade", llm_config_ids: ["c1", "c2"] },
}
```
`DASHBOARD` 的 `rounds` 包含 r1/r2/r3，`focus_round_id` 仍为 r2。加测试：

```ts
it("shows the newest draft card with finalized/invalidation counts and opens quality", async () => {
  mockApi();
  await mountDashboard(["project_manager"]);
  await vi.waitFor(() => expect(document.body.textContent).toContain("最近草稿"));
  const card = document.querySelector<HTMLElement>(".dashboard-draft-card")!;
  expect(card.textContent).toContain("第 3 轮 · 下一版召回");
  expect(card.textContent).toContain("已定稿 95 / 100 对");
  expect(card.textContent).toContain("5 个失效待确认");
  findButton("继续编辑")!.click();
  expect(routerMocks.push).toHaveBeenCalledWith("/projects/p1/rounds/r3?tab=quality");
});

it("does not show the draft card to a rater", async () => {
  mockApi();
  await mountDashboard(["rater"]);
  await vi.waitFor(() => expect(document.body.textContent).toContain("第 2 轮"));
  expect(document.body.textContent).not.toContain("最近草稿");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web test -- dashboard`
Expected: FAIL — old `pickFocusRound`; no draft card.

- [ ] **Step 3: Implement**

- 更新 `pickFocusRound` 优先级。
- DashboardPage 加 `recentDraft`/`recentDraftProgress`/`openDraft`。
- 在焦点 section 后插入草稿卡（`v-if="canManage && recentDraft && recentDraft.id !== focusRound?.id"`），用 `StatusBadge`、`AppProgress`；显示名称、状态、定稿数、失效数、创建时间、按钮。
- 文案进 locale；焦点描述更新。
- 样式复用 `.focus-card` 边框/间距，新增 `.dashboard-draft-card` 的紧凑样式；375px 不溢出。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web test -- dashboard`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/utils/dashboard.ts packages/web/src/pages/DashboardPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/utils/dashboard.test.ts packages/web/src/pages/dashboard.test.ts
git commit -m "feat(dashboard): add recent draft entry and focus priority"
```

---

### Task 3: 运行台首屏与深入分析的模式化健康卡

**Files:**
- Modify: `packages/web/src/pages/DashboardPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/pages/dashboard.test.ts`

**Interfaces:**
- `DashboardHealth` 前端接口增加 `llm` 与 routing 第二票字段（与 Task 1 同）。
- `QcReport` 增加 `llm: { pairs: number; agreementRate: number | null; kappa: number | null } | null`。
- 新 computed：
```ts
const focusMode = computed(() => focusRound.value?.judging?.mode ?? null);
const healthAgreementLabel = computed(() => ...);
const healthAgreementValue = computed(() => ...);
const healthAgreementHint = computed(() => ...);
const qcAgreementLabel = computed(() => ...);
const qcAgreementValue = computed(() => ...);
const qcAgreementHint = computed(() => ...);
const qcKappaLabel = computed(() => ...);
const qcKappaValue = computed(() => ...);
const qcKappaHint = computed(() => ...);
const qcKappaTone = computed<"default" | "warning">(() => ...);
```
- 映射：
  - cascade: 首屏 `health.routing.second_vote_agreement_rate`，hint `双票 {second_vote_agreed} / {two_vote} 对一致`；深入分析 `qcReport.llm`.
  - panel: 首屏 `health.llm.agreementRate`，hint `双 AI {agreed} / {pairs} 对一致`；深入分析 `qcReport.llm`.
  - human/human_llm: 首屏 `health.agreement.rate`，hint `{agreed} / {judged} 对一致`；深入分析 `qcReport.agreementRate/agreed/totalJudged`.
- Kappa：cascade/panel 用 `llm.kappa` + `llmKappaHint`，不显示人工阈值；human/human_llm 用现有 `kappa` + threshold。

- [ ] **Step 1: 写失败测试**

更新 `HEALTH` mock：
```ts
const HEALTH = {
  agreement: { rate: 0.75, agreed: 3, judged: 4 },
  llm: { pairs: 5, agreed: 4, agreementRate: 0.8, kappa: 0.7 },
  golden: { accuracy: 0.5, correct: 1, served: 2 },
  routing: {
    total: 10, escalated: 4, rate: 0.4, token_savings: 0.4,
    two_vote: 18, second_vote_agreed: 17, second_vote_agreement_rate: 17 / 18,
  },
};
```
`QC` mock 加 `llm: { pairs: 18, agreementRate: 17 / 18, kappa: 0.81 }`。
断言：

```ts
it("uses second-vote agreement for a cascade focus", async () => {
  mockApi();
  await mountDashboard(["project_manager"]);
  await vi.waitFor(() => expect(document.body.textContent).toContain("第二票一致率"));
  expect(metricTile("第二票一致率")?.textContent).toContain("94.4%");
  expect(metricTile("第二票一致率")?.textContent).toContain("17 / 18 对一致");
});

it("uses human agreement for a human focus", async () => {
  mockApi({ focus: "human" });
  await mountDashboard(["project_manager"]);
  await vi.waitFor(() => expect(document.body.textContent).toContain("人工双评一致率"));
  expect(metricTile("人工双评一致率")?.textContent).toContain("75.0%");
});

it("uses AI double agreement for a panel focus", async () => {
  mockApi({ focus: "panel" });
  await mountDashboard(["project_manager"]);
  await vi.waitFor(() => expect(document.body.textContent).toContain("AI 双评一致率"));
  expect(metricTile("AI 双评一致率")?.textContent).toContain("80.0%");
});
```

进阶分析：

```ts
it("switches the advanced quality card and kappa to the cascade second-vote source", async () => {
  mockApi();
  await mountDashboard(["project_manager"]);
  await vi.waitFor(() => expect(document.body.textContent).toContain("深入分析"));
  findButton("深入分析")!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("第二票一致率"));
  const advanced = document.querySelector("#dashboard-advanced")!;
  expect(metricTile("第二票一致率", advanced)?.textContent).toContain("94.4%");
  expect(metricTile("第二票 Kappa", advanced)?.textContent).toContain("0.81");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web test -- dashboard`
Expected: FAIL — old “双评一致率” label/health mapping.

- [ ] **Step 3: Implement mode mapping**

- 扩展接口/mock。
- 首屏 `MetricTile` 改 `:label="healthAgreementLabel"`；value/hint computed。
- 深入分析 `MetricTile` 标签/值/提示/Kappa 用 computed。
- `formatPercent` 对 null 返回 `kpi.noData`；`insufficient` 用于“样本不足”。
- Locale 新 keys。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web test -- dashboard`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/pages/DashboardPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/pages/dashboard.test.ts
git commit -m "feat(dashboard): switch health cards by round mode"
```

---

### Task 4: 轮次详情 QcPanel 模式化与 `?tab=quality`

**Files:**
- Modify: `packages/web/src/components/QcPanel.vue`
- Modify: `packages/web/src/pages/RoundDetailPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/components/QcPanel.test.ts`
- Test: `packages/web/src/pages/roundDetail.test.ts`

**Interfaces:**
- QcPanel props:
```ts
const props = defineProps<{
  roundId: string;
  status: string;
  mode?: string | null;
}>();
```
- `QcReport` 增加 `llm: { pairs: number; agreementRate: number | null; kappa: number | null } | null`。
- QcPanel computed：
```ts
const isLlmMode = computed(() => props.mode === "llm_cascade" || props.mode === "llm_panel");
const agreementLabel = computed(() => ...);
const effectiveAgreement = computed<number | null>(() => ...);
const effectiveAgreementDetail = computed(...);
const effectiveKappa = computed<number | null>(() => ...);
const kappaLabel = computed(() => ...);
const kappaHint = computed(() => ...);
const kappaTone = computed<"default" | "danger">(() => ...);
```
- `RoundDetailPage`:
```ts
const TAB_KEYS = ["overview", "quality", "metrics", "routing"] as const;
const requestedTab = typeof route.query.tab === "string" && TAB_KEYS.includes(route.query.tab as ...) ? route.query.tab : "overview";
const activeTab = ref(requestedTab);
```
  - 若请求的管理 tab 在 `canManageRound` 为 false 时回落 overview（在 setup 时和 `onMounted` 各检查一次）。
  - `<QcPanel :mode="mode" ... />`。
- 级联 QcPanel 显示第二票一致率/第二票 Kappa；human/human_llm 人工；panel AI 双评。

- [ ] **Step 1: 写 QcPanel 失败测试**

`mountPanel` 增加 `mode` 参数：
```ts
function mountPanel(onResampled?: () => void, status = "rating", mode: string | null = "human"): HTMLElement {
  const app = createApp(QcPanel as Component, { roundId: "round-1", status, mode, onResampled });
  ...
}
```
QC mock 加：
```ts
llm: { pairs: 18, agreementRate: 17 / 18, kappa: 0.81 },
```
测试：

```ts
it("shows human agreement and kappa for human mode", async () => {
  apiMock.mockResolvedValue(QC);
  const el = mountPanel(undefined, "rating", "human");
  await vi.waitFor(() => expect(el.textContent).toContain("人工双评一致率"));
  expect(el.textContent).toContain("75.0%");
  expect(el.textContent).toContain("人工双评 Kappa");
  expect(el.textContent).toContain("0.62");
});

it("shows second-vote agreement and kappa for cascade mode", async () => {
  apiMock.mockResolvedValue(QC);
  const el = mountPanel(undefined, "rating", "llm_cascade");
  await vi.waitFor(() => expect(el.textContent).toContain("第二票一致率"));
  expect(el.textContent).toContain("94.4%");
  expect(el.textContent).toContain("双票 17 / 18 对一致");
  expect(el.textContent).toContain("第二票 Kappa");
  expect(el.textContent).toContain("0.81");
});

it("shows AI double agreement for panel mode and sample-insufficient when missing", async () => {
  apiMock.mockResolvedValue({ ...QC, llm: { pairs: 20, agreementRate: 0.8, kappa: null } });
  const el = mountPanel(undefined, "rating", "llm_panel");
  await vi.waitFor(() => expect(el.textContent).toContain("AI 双评一致率"));
  expect(el.textContent).toContain("80.0%");
  expect(el.textContent).toContain("样本不足");
});
```

`roundDetail.test.ts`：
- `routeState` mock; add test `?tab=quality`; assert quality panel visible.
- QC mock add `llm`; ROUNDS mode cascade; expect QcPanel second-vote label in quality tab.
- Ensure rater with `?tab=quality` falls back overview.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter web test -- QcPanel roundDetail`
Expected: FAIL — QcPanel has no mode; tab query ignored.

- [ ] **Step 3: Implement QcPanel + RoundDetailPage**

- 更新 QcReport/QC mock.
- QcPanel computed + template labels/values/hints/tone; for LLM Kappa no threshold.
- RoundDetailPage tab init + role fallback; pass mode.
- Locale keys for round detail QC.
- Keep resample/golden/suspended behavior unchanged.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter web test -- QcPanel roundDetail`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/components/QcPanel.vue packages/web/src/pages/RoundDetailPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/components/QcPanel.test.ts packages/web/src/pages/roundDetail.test.ts
git commit -m "feat(round): switch QC agreement by mode and honor quality tab"
```

---

### Task 5: 文档、全量回归与本地验收

**Files:**
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Test: full commands

**Interfaces:**
- 无新接口。

- [ ] **Step 1: 更新 README 演示段**

- 6 轮：R1 人工基线、R2 AI + 人、R3 AI 双评、R4 AI 级联、R5 级联回归、R6 失效草稿。
- 10 条耳机查询 × 10 = 100 对/轮；同一查询集；R5 焦点；R6 最近草稿。
- 健康卡按模式切换：级联第二票、人工/人机人工双评、AI 双评 AI 双评；R5 第二票 94.4%、黄金 100%、Token 42%。
- 失效队列 5 条；标注员有 4 个待提交 R5 审计重评任务。
- 不写“5 个 pending 新样本”；不写“已复用”卡片数字。

- [ ] **Step 2: 更新 CHANGELOG**

顶部 Unreleased 加“演示数据”与“运行台”两条，概述 6 轮/100 对/失效草稿/最近草稿/模式化健康卡。

- [ ] **Step 3: 全量测试与构建**

Run:
```bash
pnpm --filter @queryjudge/core test
pnpm --filter web test
pnpm --filter web build
```
Expected: 全部 PASS / build 成功。

- [ ] **Step 4: 本地 reseed 与浏览器走查**

- 本地 demo server 已在 3000；通过 `POST /api/demo/reset`（本地 demo token）或重启 demo 模式服务重新 seed；确认访客手动创建的轮次被清掉。
- 浏览器（管理员）：
  - 运行台焦点 R5；健康卡显示第二票一致率 94.4%、黄金 100%、升级率 18%、Token 42%。
  - 最近草稿卡显示 R6、已定稿 95 / 100、5 个失效；点击进入质量 tab 的失效队列。
  - R1 详情显示人工双评一致率 80%；R3 详情显示 AI 双评 80%；R2 人机显示样本不足。
  - R6 失效队列 5 条，字段 diff 可见；reuse/rejudge 操作可用。
- 浏览器（标注员）：任务页能领取 R5 审计重评任务；不显示草稿卡/管理健康卡。

- [ ] **Step 5: Commit**

```bash
git add README.md CHANGELOG.md
git commit -m "docs: document the demo HAI dataset and workbench health cards"
```

---

## Self-Review

- **Spec coverage:** focus priority, recent draft, mode-aware health on both surfaces, tab query, tests, docs are covered.
- **Step scan:** every task has failing test → implement → pass → commit; mock values and exact labels are provided.
- **Type consistency:** `DashboardHealth.llm`, `routing.second_vote_*`, `QcPanel.mode`, `QcReport.llm`, `healthAgreementLabel`, `qcAgreementLabel` are named once and reused.
- **Review Focus:** six failure modes each have a test in the owning task.
- **Proportion:** no full component bodies transcribed; computed names, props, and assertions carry the decisions.
