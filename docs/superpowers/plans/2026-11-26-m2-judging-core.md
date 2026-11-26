# M2 判定核心 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 打通完整测评工作流：query 导入 → 轮次创建（上传搜索结果文件）→ 双盲双评派单 → 提交判分 → 分歧盲仲裁 → 权威标签（GoldLabel）落库，并配齐项目详情、标注台、仲裁台三个前端界面。

**Architecture:** 在 M1 骨架上扩展。worker 端新增 8 张表（迁移 0002）、判定状态机服务、派单/提交/仲裁三组路由；web 端新增项目详情页（query 导入 + 轮次向导）、标注台、仲裁台。文件导入在 M2 为**请求内同步解析**（上限 5MB），R2+Queues 异步管线随 M6 搜索源接入一并引入（设计文档 §7 的 import_files/R2 方案延后——M2 数据量上限 2k query × 20 结果，同步解析足够，避免为里程碑出口标准之外的基建付出复杂度）。

**Tech Stack:** 同 M1（Hono + Drizzle + D1 + vitest cloudflareTest；Vue 3 + Element Plus + vue-i18n）。指纹用 Web Crypto `crypto.subtle.digest('SHA-256', ...)`。

**Spec:** `docs/2026-11-25-search-relevance-evaluation-design.md`（§6.1 判定状态机、§7 数据模型相关表、§9 标注台/仲裁台、§13 决定 6 盲仲裁）

## Global Constraints

- **双盲**：同一 pair 不得派给同一用户两次（`assignments (pair_id, user_id)` 唯一兜底）；任何返回给标注员的响应不得包含另一判定人的身份；仲裁界面两个判分以"判定 A/判定 B"匿名呈现，**不得回传 judge_id**。
- **盲仲裁**：仲裁员不得拿到自己参与过初评的 pair。
- **判分校验**：grade 为整数 `0..(project.grading_config.levels - 1)`（默认 levels=4，即 0-3）；**grade < 2 时 reason 必填**（spec §9），缺省 400 `{ error: "reason_required" }`。
- **GoldLabel**：pair 定稿即写；`(project_id, query_id, product_id)` 上 active 记录唯一（部分唯一索引 `WHERE active = 1`）；再次定稿同键时旧记录 `active=0, superseded_by=<新id>`，新版本 version+1。M2 的 source 枚举只用 `'human'`（双评一致）与 `'arbitration'`。
- **Pair 状态机**：`pending → rating（已派/已交 1 份）→ [两人一致→ finalized] / [分歧→ arbitration → finalized]`。
- **Round 状态机**：`draft → rating → arbitrating（存在待仲裁 pair 且无双评待办）→ done（全部 finalized）`，状态由系统按进度自动迁移。
- **派单原子性**：GET next 选 pair 与建 assignment 必须防并发双派——条件查询 + 唯一约束冲突重试；同一 pair 的 assignment 总数不得超过 2（M2 不设 assignment 过期重派，记入已知限制，后续里程碑补）。
- 导入同步解析上限 5MB，超出 413 `{ error: "file_too_large" }`。
- 前端：中文优先，全部文案走 `page.*` 语言包；角色导航（rater 见"标注台"、arbitrator 见"仲裁台"、admin/PM 全见）。
- Conventional Commits；TDD（每任务先写失败测试）。

## Review Focus

1. **双盲泄露**：GET next / arbitration next 的响应体中不得出现 `judge_id`、`user_id`、用户名等可识别另一判定人的字段。
2. **并发派单**：同用户并发两次 GET next 不得拿到同 pair 的两个 assignment；两不同用户并发 GET next 可使同 pair 达到 2 个 assignment 但不得超过。
3. **自我仲裁**：仲裁员是某 pair 初评之一时，arbitration/next 必须跳过该 pair。
4. **重复提交**：同一 assignment 重复 submit → 第二次 409 `{ error: "already_submitted" }`，不产生第二条 judgment，不改变 pair 状态。
5. **GoldLabel 版本化**：同 (query, product) 在两个轮次先后定稿 → 旧 active=0 且 superseded_by 指向新记录，新 version=2，任意时刻 active 唯一。

---

### Task 1: 迁移 0002 与判定域 schema + 指纹/哈希工具

**Files:**
- Create: `packages/worker/src/db/schema-judging.ts`（8 张新表，而后在 `src/db/schema.ts` re-export）
- Create: `packages/worker/drizzle/0002_*.sql`（drizzle-kit generate）
- Create: `packages/worker/src/judging/fingerprint.ts`
- Test: `packages/worker/test/fingerprint.test.ts`、`packages/worker/test/schema-judging.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // fingerprint.ts
  export async function productFingerprint(
    fields: string[],                       // 如 ["title","category","image_url","price"]
    product: Record<string, unknown>,       // 含这些 key 的对象
  ): Promise<string>;                        // 64 hex，sha256；字段缺失按 "" 参与；键序无关
  export function queryHash(text: string): string; // sha256 同步版不可用时用纯 JS 实现；统一：trim + 压缩连续空白 + 小写化后 sha256 hex
  ```
  （说明：`crypto.subtle` 是异步的；`queryHash` 若需同步使用，允许用 djb2/自实现 sha256——选定后签名不变，测试锁定行为。）
- Produces（schema-judging.ts，列定义逐字）：
  - `queries`: id text pk, project_id→projects, text notnull, category text null, query_type text null, frequency integer null, hash text notnull, created_at；唯一 `(project_id, hash)`
  - `product_snapshots`: id pk, project_id, product_id text notnull, title text, category text null, image_url text null, price text null, attrs text json null, fingerprint text notnull, captured_at, round_id→eval_rounds null；唯一 `(round_id, product_id)`
  - `eval_rounds`: id pk, project_id, name notnull, status text notnull default 'draft'（枚举 draft/rating/arbitrating/done）, config text json default '{}', created_at
  - `pairs`: id pk, round_id→eval_rounds, query_id→queries, product_id text notnull, snapshot_id→product_snapshots, rank integer notnull, status text notnull default 'pending'（pending/rating/arbitration/finalized）, reuse_flag integer default 0；唯一 `(round_id, query_id, product_id)`；索引 `(round_id, status)`
  - `assignments`: id pk, pair_id→pairs, user_id→users, kind text notnull default 'initial', seq integer notnull, status text notnull default 'assigned'（assigned/submitted/expired）, assigned_at, submitted_at null；唯一 `(pair_id, user_id)`
  - `judgments`: id pk, pair_id→pairs, assignment_id→assignments null, source text notnull（human/arbitration）, grade integer notnull, reason text null, judge_id→users null, created_at；索引 `(pair_id)`
  - `arbitrations`: id pk, pair_id→pairs, arbitrator_id→users, grade integer notnull, reason text notnull, overruled_assignment_ids text json notnull, created_at
  - `gold_labels`: id pk, project_id, query_id→queries, product_id text notnull, grade integer notnull, version integer notnull default 1, source text notnull, active integer notnull default 1, superseded_by text null, created_at, updated_at；部分唯一索引 `(project_id, query_id, product_id) WHERE active = 1`

- [ ] **Step 1: 写失败测试**

fingerprint.test.ts：同对象键序不同 → 同指纹；缺字段与空串等价；改一个字段值 → 指纹变化；queryHash 对 `" 蓝牙  耳机 "` 与 `"蓝牙耳机"`…（按选定的规范化规则断言，含大小写）。schema-judging.test.ts：应用迁移后，插入各表一行并读回；验证 pairs/assignments/queries 唯一约束与 gold_labels 部分唯一索引（插入两条 active 同键 → 报错；一条 active + 一条 inactive → 成功）。

- [ ] **Step 2: 跑测试确认失败** — `pnpm --filter worker test`，Expected: FAIL（no such table / 模块不存在）

- [ ] **Step 3: 实现 schema + drizzle-kit generate + fingerprint.ts**，应用迁移 `--local`

- [ ] **Step 4: 跑测试确认通过** — Expected: PASS

- [ ] **Step 5: 提交** — `feat: add judging domain schema and fingerprint utils`

---

### Task 2: Query 导入 API

**Files:**
- Create: `packages/worker/src/judging/parse.ts`
- Create: `packages/worker/src/routes/queries.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/queries.test.ts`

**Interfaces:**
- Consumes: `requireAuth`、`requireRole('tenant_admin','project_manager')`、`tenantScope`、`queryHash`、Task 1 表
- Produces:
  - `parse.ts`：`parseDelimited(content: string, format: 'csv'|'jsonl'): Array<Record<string,string>>`（CSV 首行表头；JSONL 每行一对象）；`normalizeQueryRow(raw): { text, category?, queryType?, frequency? } | null`（无 text 返回 null）
  - `POST /api/projects/:id/queries/import` body `{ format: 'csv'|'jsonl', content: string }`（≤5MB）→ 逐行规范化、hash 去重（库内已存在与文件内重复都计 duplicate）→ `201 { imported, duplicates, skipped }`
  - `GET /api/projects/:id/queries?limit=50&offset=0` → `{ queries: [...], total }`

- [ ] **Step 1: 写失败测试**：CSV 与 JSONL 各导入若干行（含重复、缺 text 行）；重复导入同文件 → imported=0, duplicates=N；非 admin/rater 调用 403；响应体不含不该有的字段。

- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过（`pnpm --filter worker test`）

- [ ] **Step 5: 提交** — `feat: add query import API`

---

### Task 3: 轮次创建与搜索结果导入 API

**Files:**
- Create: `packages/worker/src/routes/rounds.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/rounds.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `parseDelimited`、Task 1 全部、`productFingerprint`、项目 `fingerprint_fields` 配置
- Produces:
  - `POST /api/projects/:id/rounds` body `{ name }` → 创建 draft 轮次 `201 { round }`
  - `GET /api/projects/:id/rounds` → 列表（含各状态 pair 计数）
  - `POST /api/rounds/:id/import-results` body `{ format, content }`（≤5MB）：每行 `{ query, product_id, title?, category?, image_url?, price?, rank, attrs? }`。规则：`query` 必须已存在于项目 query 集（不匹配计入 `unmatched_queries`，去重后返回样例前 20 条，不创建 pair）；同 (query, product_id) 重复行取首次出现；按行创建 product_snapshot（算指纹，round_id=本轮）与 pair（status 'pending'）。→ `201 { pairs_created, queries_unmatched, unmatched_samples }`；仅 draft 轮次可导入，否则 409
  - `POST /api/rounds/:id/start`：draft→rating，要求 pairs_created > 0，否则 409 `{ error: "no_pairs" }`

- [ ] **Step 1: 写失败测试**：完整流——建项目→导入 queries→建轮次→导入结果（含未知 query、重复行）→断言 pairs/快照/指纹正确、unmatched 计数与样例、非 draft 再导入 409、start 状态迁移。

- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过

- [ ] **Step 5: 提交** — `feat: add round creation and results import`

---

### Task 4: 判定定稿服务（状态机 + GoldLabel 写入）

**Files:**
- Create: `packages/worker/src/judging/finalize.ts`
- Create: `packages/worker/src/judging/grading.ts`
- Test: `packages/worker/test/finalize.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // grading.ts
  export function validateGrade(grade: unknown, levels: number): number | null; // 非法→null
  export function reasonRequired(grade: number): boolean;                        // grade < 2
  // finalize.ts
  export async function finalizePair(
    db: DrizzleDb,
    pairId: string,
    grade: number,
    source: 'human' | 'arbitration',
  ): Promise<{ goldLabelId: string }>;
  // 语义：pairs.status='finalized'；gold_labels 版本化写入（同 (project_id,query_id,product_id) 有 active → 旧 active=0 + superseded_by，新 version+1）；两步写必须在 D1 batch 中完成。
  ```

- [ ] **Step 1: 写失败测试**：首次定稿 → version 1 active；同键再定稿（模拟第二轮）→ 旧 superseded、新 version 2、active 唯一；validateGrade 边界（-1、0、3、4、'2'、null，levels=4）；reasonRequired(0/1/2)。

- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过

- [ ] **Step 5: 提交** — `feat: add pair finalization service with gold label versioning`

---

### Task 5: 派单 API（GET next，原子分配）

**Files:**
- Create: `packages/worker/src/routes/tasks.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/tasks.test.ts`

**Interfaces:**
- Consumes: Task 1/3 表、`requireAuth`、`tenantScope`
- Produces:
  - `GET /api/projects/:id/tasks/next`（角色 rater 或任意登录用户中有 rater/arbitrator/admin membership 者——M2 简化：任何登录用户都可取标注任务，角色菜单在前端控制；**记录此简化供评审**）：
    选 pair 条件——所属轮次 status='rating'，pair.status IN ('pending','rating')，pair 的 assignments 总数 < 2，当前用户在该 pair 无 assignment；按 pair.id 升序取首个，插入 assignment（seq = 当前 pair assignments 数+1，kind='initial'）；唯一冲突则尝试下一 pair（最多重试 5 次）。无任务 → `200 { task: null }`。
    有任务 → `200 { task: { assignment_id, pair: { id, rank }, query: { text }, product: { title, category, image_url, price, attrs }, grading: { levels } } }` — **不得包含任何 judge 信息**。

- [ ] **Step 1: 写失败测试**：双评派发——A 取到任务，B 取到同 pair，C（第三人）取不到该 pair；A 再取 → 拿到不同 pair；全部派完 → task:null；同用户并发两次 GET（Promise.all）→ 只有一个 assignment（Review Focus 2）；响应体字段扫描无 judge_id/user_id（Review Focus 1）。

- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过

- [ ] **Step 5: 提交** — `feat: add atomic task dispatch API`

---

### Task 6: 判分提交 API（双评决议）

**Files:**
- Create: `packages/worker/src/routes/judgments.ts`
- Modify: `packages/worker/src/index.ts`
- Test: `packages/worker/test/judgments.test.ts`

**Interfaces:**
- Consumes: Task 4 `validateGrade/reasonRequired/finalizePair`、Task 5 派单
- Produces:
  - `POST /api/tasks/:assignmentId/submit` body `{ grade, reason? }`：
    校验 assignment 属于当前用户且 status='assigned'（否则 404 / 409 `{ error: "already_submitted" }`）；grade 校验（非法 400 `{ error: "invalid_grade" }`）；grade<2 且无 reason → 400 `{ error: "reason_required" }`。
    D1 batch：insert judgment(source='human', judge_id=当前用户) + assignment→submitted(submitted_at)。
    然后：统计该 pair 的 human judgments——1 份 → pair.status='rating'；2 份 → 一致则 `finalizePair(..., grade, 'human')`，不一致则 pair.status='arbitration'，并检查轮次是否进入 arbitrating（该轮无 pending/rating pair 且存在 arbitration pair → round.status='arbitrating'）。
    → `200 { result: 'recorded' | 'agreed' | 'to_arbitration' }`（不泄露对方判分）

- [ ] **Step 1: 写失败测试**：覆盖 Global Constraints 全部校验分支；两人提交一致 → pair finalized + gold_label version1；两人分歧 → arbitration + round 变 arbitrating（构造唯一 pair 的轮次）；重复提交 409 且无第二条 judgment（Review Focus 4）；非本人 assignment 提交 404。

- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过

- [ ] **Step 5: 提交** — `feat: add judgment submission with dual-rating resolution`

---

### Task 7: 仲裁 API + 轮次进度/完结

**Files:**
- Create: `packages/worker/src/routes/arbitration.ts`
- Modify: `packages/worker/src/index.ts`、`packages/worker/src/routes/rounds.ts`（进度端点）
- Test: `packages/worker/test/arbitration.test.ts`

**Interfaces:**
- Consumes: `finalizePair`、Task 6 的轮次状态迁移逻辑
- Produces:
  - `GET /api/projects/:id/arbitration/next`（角色 arbitrator/admin/PM）：选 pair.status='arbitration' 且当前用户不是该 pair 任一 human judge（Review Focus 3）；响应 `{ case: { pair_id, query, product, judgments: [{ label: 'A', grade, reason }, { label: 'B', grade, reason }], grading } }` — **A/B 随机排序（每次请求独立 shuffle），不得回传 judge_id/assignment 与用户身份映射**；无案件 → `{ case: null }`。
  - `POST /api/arbitration/:pairId/submit` body `{ grade, reason }`（reason 必填）：校验 pair.status='arbitration'、当前用户非初评人；D1 batch：insert arbitration（overruled_assignment_ids = 两份初评 assignment id）+ insert judgment(source='arbitration') + `finalizePair(..., grade, 'arbitration')`；随后检查轮次全部 finalized → round.status='done'。
  - `GET /api/rounds/:id/progress` → `{ status, total, pending, rating, arbitration, finalized, percent }`

- [ ] **Step 1: 写失败测试**：完整闭环（导入→双评分歧→仲裁→gold_label source=arbitration → round done）；自我仲裁跳过（仲裁员是初评之一 → 拿到其他 pair 或 null）；A/B 响应无 judge_id（Review Focus 1/3）；progress 计数正确。

- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过

- [ ] **Step 5: 提交** — `feat: add blind arbitration and round lifecycle`

---

### Task 8: 前端——项目详情页（query 导入 + 轮次向导）

**Files:**
- Create: `packages/web/src/pages/ProjectDetailPage.vue`
- Create: `packages/web/src/components/QueryImportDialog.vue`、`packages/web/src/components/RoundCreateWizard.vue`
- Modify: `packages/web/src/router.ts`、`packages/web/src/pages/ProjectsPage.vue`（行可点击跳转）、`packages/web/src/locales/zh-CN.ts`

**Interfaces:**
- Consumes: Task 2/3/7 API、`api` client
- Produces: `/projects/:id` 页面：头部（项目名）+ Tabs「查询集 / 轮次」。查询集 tab：总数 + 列表（分页）+ 导入对话框（粘贴 textarea 或选文件，格式选择 csv/jsonl，结果反馈 imported/duplicates/skipped）。轮次 tab：轮次列表（名称/状态/进度条/创建时间）+ 创建向导（命名 → 上传结果文件 → 前端预解析预览：识别行数、匹配/未匹配 query 数 → 确认提交 import-results → start）。点击轮次 → `/rounds/:id`。

- [ ] **Step 1: 实现**（页面无单测要求；文案全走 `page.projectDetail.*`）
- [ ] **Step 2: 验证** `pnpm -r test` 绿 + `pnpm --filter web build`
- [ ] **Step 3: 提交** — `feat: add project detail page with query import and round wizard`

---

### Task 9: 前端——标注台

**Files:**
- Create: `packages/web/src/pages/RatingPage.vue`
- Modify: `packages/web/src/router.ts`、`packages/web/src/components/AppLayout.vue`（角色菜单）、`packages/web/src/locales/zh-CN.ts`

**Interfaces:**
- Consumes: Task 5/6 API
- Produces: `/tasks` 标注台：进入即 GET next。布局：顶部 query 文本（大字）+ 商品卡片（图/标题/类目/价格/属性）+ 0-3 判分按钮（文案：0 不相关 / 1 弱相关 / 2 部分满足 / 3 完全满足，走语言包）+ grade<2 时显示理由输入框（必填校验）+ 提交按钮。键盘快捷键 0-3 选择、Enter 提交。提交成功后自动加载下一题；`task: null` 时显示"暂无任务"空态。页面状态机用 pinia store `stores/rating.ts`（含当前 task、提交中标记、错误提示）。

- [ ] **Step 1: 写失败测试**：store 单测——load next 填充 task；grade<2 无 reason 时 submit 被拦截（本地校验，不发请求）；提交成功后自动取下一题；task null 空态。
- [ ] **Step 2-4:** 跑失败 → 实现 → 跑通过（`pnpm -r test` + build）
- [ ] **Step 5: 提交** — `feat: add rating workbench`

---

### Task 10: 前端——仲裁台 + 轮次详情 + 端到端走查 + 文档

**Files:**
- Create: `packages/web/src/pages/ArbitrationPage.vue`、`packages/web/src/pages/RoundDetailPage.vue`
- Modify: `packages/web/src/router.ts`、`AppLayout.vue`、`zh-CN.ts`、`README.md`（M2 功能清单）

**Interfaces:**
- Consumes: Task 7 API、Task 8 的 `/rounds/:id` 路由声明
- Produces:
  - `/arbitration` 仲裁台：query + 商品卡片 + 判定 A/B 对比卡（grade + reason，匿名）+ 自己的判分选择 + 理由（必填）+ 提交 → 下一案；空态。
  - `/rounds/:id` 轮次详情：状态徽标、进度条（各状态计数）、start 按钮（draft 时）、快捷入口（去标注/去仲裁）。
  - 端到端走查（真实浏览器或 curl 全程）：建项目 → 导入 20 条 query → 建轮次 → 导入结果文件（每 query 5 个商品）→ start → 两个 rater 账号各判完全部 → 分歧案例出现在仲裁台 → 仲裁 → round done + gold_labels 校验。证据记入报告。

- [ ] **Step 1: 实现两个页面 + 路由 + 菜单 + 语言包**
- [ ] **Step 2: 验证** `pnpm -r test` 绿 + build + 端到端走查（记录证据）
- [ ] **Step 3: README 补 M2 功能清单；提交** — `feat: add arbitration workbench, round detail and M2 docs`

---

## Self-Review 记录

- **Spec 覆盖**：§6.1 状态机→Task 4/6/7；§6.2 复用——**M2 不含**（M3 范围，指纹字段与 reuse_flag 已落 schema 预留）；§7 相关 8 表→Task 1；§9 标注台/仲裁台（理由 grade<2 必填、盲仲裁）→Task 6/7/9/10；§13-6 盲仲裁→Task 7。文件同步导入为对 §7 import_files/R2 方案的有意延后（见 Architecture 段说明）✅
- **类型一致性**：finalizePair/validateGrade/parseDelimited/productFingerprint/queryHash 签名跨任务引用一致；路由路径 /api/projects/:id/(queries|rounds|tasks|arbitration) 前后端一致 ✅
- **Review Focus 落点**：1→Task 5/7 响应字段测试；2→Task 5 Promise.all 测试；3→Task 7 自我仲裁测试；4→Task 6 重复提交测试；5→Task 4 版本化测试 ✅
- **已知限制（记录在案，后续里程碑）**：assignment 无过期重派；M2 任何登录用户可取标注任务（前端菜单控角色）；仲裁 A/B 排序无持久化（刷新可能变序）。
