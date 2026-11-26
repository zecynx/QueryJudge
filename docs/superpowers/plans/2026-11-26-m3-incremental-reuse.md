# M3 增量复用 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现判定复用与失效检测：新轮次导入结果时，按 (query, product_id) 匹配权威标签并比对商品指纹——指纹未变自动复用（零标注成本），指纹变化进失效确认队列（项目经理批量决策重评/豁免复用），无标签新评；轮次全程展示复用率。

**Architecture:** 在 M2 之上扩展。迁移 0003 给 `gold_labels` 加 `fingerprint` 列（定稿时记录标签所基于的快照指纹）、给 `pairs` 加失效检测暂存列；复用检测作为独立纯函数服务在导入完成后自动执行；失效确认队列 = 新 pair 状态 `invalidated` + 一组批量决策 API；前端轮次详情加失效确认界面与复用统计。

**Tech Stack:** 同 M1/M2（Hono + Drizzle + D1 + vitest cloudflareTest；Vue 3 + Element Plus + vue-i18n）。

**Spec:** `docs/2026-11-25-search-relevance-evaluation-design.md`（§6.2 增量复用与失效检测、§13 决定 2）

## Global Constraints

- **复用语义**：同 (project_id, query_id, product_id) 存在 active gold_label 且其 `fingerprint` 等于本轮新快照指纹 → pair 直接 `finalized` + `reuse_flag=1` + 写入 judgment(source='reused', grade=标签值, judge_id=null, reason='复用自第 N 版标签')；**不创建新 gold_label 版本**（复用是引用，不是重新定稿）。
- **失效语义**：存在 active gold_label 但指纹不同 → pair.status='invalidated'，暂存 `prev_grade`（旧标签值）与 `prev_fingerprint`（旧指纹），不派发不评。PM 决策：重评 → 回 'pending'（清暂存列）；豁免复用 → 按复用语义定稿，reason 记为 `豁免复用：<用户理由>`。
- **失效判断基准**：gold_labels.fingerprint 记录的是**定稿时**该 pair 快照的指纹；旧数据（M2 时代无此列）的 null 指纹一律视为失效进队列（保守优先）。
- **幂等**：同一 draft 轮次可多次导入；复用检测只处理 status='pending' 的 pair（已 finalized/invalidated 的不重复处理）。
- **盲态不破**：失效队列 UI 展示的是商品新旧快照对比与旧标签，不含任何标注员身份。
- **轮次冻结**：import-results 仍仅 draft 可调用；start 时若仍有 invalidated pair → 409 `{ error: "unresolved_invalidations", count }`（必须清空队列才能启动）。
- 既有行为不破：M2 的全部契约与测试继续通过。
- Conventional Commits；TDD；前端文案全走语言包。

## Review Focus

1. **复用正确性**：复用 pair 的 gold_label 不被新建/不被版本+1（复用后同键仍只有 1 条 active、version 不变）。
2. **失效检出**：改标题/改类目/改价格（配置的指纹字段）→ invalidated；改未配置字段（如 attrs 不在默认配置）→ 仍复用。
3. **null 指纹保守失效**：模拟 M2 旧数据（gold_label.fingerprint 为 null）→ 一律 invalidated。
4. **队列清空才能启动**：存在 invalidated pair 时 start → 409 且 count 正确。
5. **豁免可追溯**：豁免复用的 judgment.reason 带 `豁免复用：` 前缀与操作者理由；重评后新定稿正常走双评/仲裁流程并产生新版本标签。

---

### Task 1: 迁移 0003 + finalizePair 写入指纹

**Files:**
- Modify: `packages/worker/src/db/schema-judging.ts`（gold_labels 加 `fingerprint text null`；pairs 加 `prev_grade integer null`、`prev_fingerprint text null`；judgments.source 枚举注释扩展 'reused'；pairs.status 枚举注释扩展 'invalidated'）
- Create: `packages/worker/drizzle/0003_*.sql`
- Modify: `packages/worker/src/judging/finalize.ts`（定稿时从 pair 的 snapshot 读 fingerprint 写入 gold_label）
- Test: `packages/worker/test/finalize.test.ts`（追加）

**Interfaces:**
- Produces: `finalizePair` 签名不变（`fingerprint` 内部从 snapshot 取）；schema 新列供 Task 2+ 使用。

- [ ] **Step 1: 写失败测试**：定稿后 gold_label.fingerprint 等于该 pair 快照指纹；pairs 新列可读写。
- [ ] **Step 2: 跑测试确认失败**
- [ ] **Step 3: 实现**：schema 加列 → drizzle-kit generate 0003 → finalizePair 经 snapshot_id join 取 fingerprint（snapshot 必存在，取不到则报错）→ 应用迁移
- [ ] **Step 4: 跑测试确认通过**（含 M2 既有测试不回退）
- [ ] **Step 5: 提交** — `feat: record snapshot fingerprint on gold labels`

---

### Task 2: 复用检测服务

**Files:**
- Create: `packages/worker/src/judging/reuse.ts`
- Test: `packages/worker/test/reuse.test.ts`

**Interfaces:**
- Consumes: Task 1 schema、`finalize` 同源 DB
- Produces:
  ```ts
  export interface ReuseReport { reused: number; invalidated: number; fresh: number; }
  export async function detectReuse(db: DrizzleDb, roundId: string): Promise<ReuseReport>;
  // 语义：对轮次内全部 status='pending' 的 pair——
  //   查 (project_id, query_id, product_id) 的 active gold_label：
  //   无 → fresh（不动）
  //   有且 gold.fingerprint 非空且等于本轮快照 fingerprint → 复用定稿（见 Global Constraints 复用语义）
  //   否则 → pair.status='invalidated'，prev_grade=gold.grade，prev_fingerprint=gold.fingerprint
  // 分批处理（沿用 INSERT_CHUNK_SIZE 思路）；返回三分类计数。
  ```

- [ ] **Step 1: 写失败测试**：构造两轮——R1 定稿若干 pair（含 human/arbitration 两种 source）；R2 导入相同 query + 部分商品不变/部分改指纹字段/部分改非配置字段/部分无标签新商品 + 一个 null 指纹旧标签（模拟 M2 数据，直接 SQL 造）。断言三分类计数与各 pair 终态、judgment 行、gold_label 版本不变、idempotent（二次运行全 fresh=0 之外不变）。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add label reuse detection service`

---

### Task 3: 导入集成复用检测

**Files:**
- Modify: `packages/worker/src/routes/rounds.ts`（import-results 末尾调用 detectReuse；响应扩展）
- Modify: `packages/worker/src/routes/rounds.ts` start（invalidated 未清空 409）
- Test: `packages/worker/test/rounds.test.ts`（追加）、`packages/worker/test/reuse.test.ts`

**Interfaces:**
- Consumes: `detectReuse`
- Produces: import-results 响应扩展为 `201 { pairs_created, queries_unmatched, unmatched_samples, invalid_rows, invalid_samples, reuse: { reused, invalidated, fresh } }`；start 在存在 invalidated pair 时 `409 { error: "unresolved_invalidations", count }`。

- [ ] **Step 1: 写失败测试**：完整两轮场景——R1 评完 → R2 导入（部分复用/部分失效/部分新）→ 响应计数正确 → R2 start 409 → 处理队列后 start 成功。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: integrate reuse detection into results import`

---

### Task 4: 失效确认队列 API

**Files:**
- Create: `packages/worker/src/routes/invalidations.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/invalidations.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/rounds/:id/invalidations`（PM/admin）→ `{ items: [{ pair_id, query_text, product_id, prev_grade, current_snapshot: { title, category, image_url, price, attrs }, previous_snapshot: { title, ... } | null, changed_fields: string[] }] }`（previous_snapshot 从该商品**上一轮次**的快照查——经 gold_label 的指纹找最近同 fingerprint 的快照；找不到则 null，UI 显示"无历史快照"）；`changed_fields` 为项目指纹字段中值发生变化的字段名列表。
  - `POST /api/rounds/:id/invalidations/resolve`（PM/admin）body `{ pair_ids: string[], action: 'rejudge' | 'reuse', reason?: string }`：批量处理；reuse 必须带 reason（否则 400 `reason_required`）；逐 pair 执行对应语义（见 Global Constraints）；响应 `{ resolved: number }`。非 draft 轮次 409。
- 全部操作写 judgments.reuse 时 reason 带 `豁免复用：` 前缀。

- [ ] **Step 1: 写失败测试**：队列内容（含 changed_fields 计算、previous_snapshot 查找与 null 情形）；批量 rejudge（回 pending、可正常派单走完双评）；批量 reuse 无 reason 400、带 reason 成功（gold_label 版本不变、judgment reason 前缀正确）；非 draft 409；rater 403。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: add invalidation queue API`

---

### Task 5: 轮次统计扩展（复用率）

**Files:**
- Modify: `packages/worker/src/routes/rounds.ts`（progress 与 rounds 列表）
- Test: `packages/worker/test/rounds.test.ts`、`packages/worker/test/arbitration.test.ts`（不回退）

**Interfaces:**
- Produces: `GET /api/rounds/:id/progress` 扩展 → `{ status, total, pending, rating, arbitration, invalidated, finalized, percent, reuse: { reused, fresh_judged, invalidated_pending } }`（reused=复用定稿数；fresh_judged=人工/仲裁定稿数；invalidated_pending=待确认数）；rounds 列表的 pairCounts 同步含 invalidated。

- [ ] **Step 1: 写失败测试**：统计口径（reused 经 reuse_flag=1 计；fresh_judged=finalized 且 reuse_flag=0）。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过
- [ ] **Step 5: 提交** — `feat: extend round progress with reuse statistics`

---

### Task 6: 前端——失效确认队列 + 轮次详情复用统计

**Files:**
- Modify: `packages/web/src/pages/RoundDetailPage.vue`（复用统计卡 + 失效确认区）
- Create: `packages/web/src/components/InvalidationQueue.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/components/RoundCreateWizard.vue`（导入结果展示复用三分类计数）

**Interfaces:**
- Consumes: Task 4/5 API
- Produces: 轮次详情页新增——复用统计条（复用 X / 新评 Y / 待确认 Z）；失效确认队列（每条：query、新旧快照对比（标题/类目/价格/变更字段高亮）、旧标签值；多选 + 批量"重新评审"/"豁免复用"（后者弹理由输入）；仅 PM/admin 可见可操作，rater 视角隐藏）。向导导入完成页展示 reuse 三分类。

- [ ] **Step 1: 实现**（无单测要求；文案全走 `page.roundDetail.*`）
- [ ] **Step 2: 验证** `pnpm -r test` 绿 + `pnpm --filter web build`
- [ ] **Step 3: 提交** — `feat: add invalidation queue UI and reuse stats`

---

### Task 7: 端到端走查 + 文档

**Files:**
- Modify: `README.md`（M3 功能：复用与失效检测说明、豁免语义）
- Test: 走查证据

**Interfaces:**
- Consumes: 全部前序任务
- Produces: 走查记录——R1 全评（12 pair）→ R2 导入"3 个商品改标题/2 个改 attrs（非指纹字段）/5 个不变/2 个新商品"→ 验证 7 复用（5 不变+2 改 attrs）/3 失效/2 新评 → 队列操作（1 重评 2 豁免）→ start → 重评 pair 完成双评 → R2 done → 复用率统计正确。

- [ ] **Step 1: 走查**（curl/脚本全程，证据含各阶段 progress 与 gold_labels 抽查）
- [ ] **Step 2: README 更新**
- [ ] **Step 3: 提交** — `docs: add M3 reuse walkthrough evidence and readme`

---

## Self-Review 记录

- **Spec 覆盖**：§6.2 指纹复用/失效队列/下架不动旧标签/轮次冻结 → Task 1-6 全覆盖；豁免追溯 → Task 4；复用率量化 → Task 5 ✅
- **类型一致性**：detectReuse/ReuseReport、invalidations API 契约跨任务一致 ✅
- **Review Focus 落点**：1→Task 2 版本不变测试；2→Task 2 指纹字段敏感性测试；3→Task 2 null 指纹测试；4→Task 3 start 409 测试；5→Task 4 reason 前缀 + 重评全流程测试 ✅
- **已知限制（记录在案）**：失效队列的 previous_snapshot 查找是"最近同指纹快照"启发式；下架商品不产生 pair（行为即文档，M5 指标中缺席）。
