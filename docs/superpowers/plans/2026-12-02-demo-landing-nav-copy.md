# Demo 主页刷新 + 导航分区 + 文案统一 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按已确认设计刷新 demo 主页信息、重排导航分区、统一全站术语，并以 1.3.0 发布收尾。

**Architecture:** 全部改动在 `packages/web`（locales 值、nav 结构、4 处页面副标题、LandingPage 网格 CSS）+ README/CHANGELOG；worker、API、权限零改动。用两个轻量 vitest 文件把术语与主页内容钉死，防止回退。

**Tech Stack:** Vue 3 + vue-i18n（zh-CN 单语言）、vitest、Element Plus。

**Spec:** `docs/superpowers/specs/2026-12-02-demo-landing-nav-copy-design.md`（术语表与全部文案措辞以此为准）

## Global Constraints

- 只改 `packages/web` 与 README、CHANGELOG；**不动 worker / API / 角色权限**。
- i18n 只改 value 不改 key；唯二新增 key 是 4 个页面副标题（Task 4）。
- 术语措辞逐字以设计文档「最终术语表」为准；简写语境（轮次详情标题、版本对比、正文「本轮/第 N 轮」）**不改**。
- 禁用词（改后零出现）：`评审`、`推翻`、`打分`、`金标题库`；`评分` 仅保留于「LLM 评分员」。
- 每个 Task 结束跑 `pnpm --filter web test`，全部完成后跑 `pnpm -r test` 与 `pnpm --filter web build`。
- Commit message 沿用仓库惯例（`feat(web): …` / `docs: …`，见 git log）。

## Review Focus

1. **QuerySetsPage 有两个 `.page-header`**（列表 ~L233 / 详情 ~L277）：副标题只加列表视图——Task 4 用 grep 钉死（全文件 `page-subtitle` 恰 1 处）。
2. **简写语境被误改**（如 `roundDetail.title` 被顺手改成「评测轮次详情」）——Task 2 测试钉死 `roundDetail.title === "轮次详情"`。
3. **纯仲裁员导航缺 rounds 或多出项**（arbitrator 非 EXAM_TAKERS、非 PM）——Task 1 测试钉死 arbitrator 完整 keys。
4. **flow 改 6 项后网格错乱**（桌面 3×2、≤900px 2 列）——Task 3 构建后手动走查。
5. **demo 重置口径三处不一致**（横幅 / hero 注 / 页脚）——Task 3 测试断言三处均含 `03:17 (UTC)`。

---

### Task 1: 导航重排——评测轮次入工作组

**Files:**
- Modify: `packages/web/src/utils/nav.ts`（work/data 两组构建逻辑，L30–55）
- Test: `packages/web/src/utils/nav.test.ts`

**Interfaces:**
- Consumes: 无（locale 的 `layout.navRounds` 值在 Task 2 改，本任务只动结构与 labelKey 引用，二者解耦）。
- Produces: `buildNavSections(roles, projectId)` 新顺序——work＝`rating → arbitration → rounds → myRecords → exam`，data＝`querySets → queries`；AppLayout 消费方式不变。

- [ ] **Step 1: 改测试（先失败）**

`nav.test.ts` 四处更新：
- rater 用例：标题改为「rater sees 标注台/评测轮次/我的记录/准入考试/查询库」，keys 断言改为 `["rating","rounds","myRecords","exam","queries"]`（sections 仍 `["work","data"]`）。
- PM+arbitrator 用例 keys 改为 `["arbitration","rounds","exam","querySets","queries","performance","golden","searchSources","llm","projectManage"]`。
- 「query sets nav item」用例：data 组断言改为 `["querySets","queries"]`，并新增断言 work 组 items 含 `rounds`、data 组不含 `rounds`。
- 新增 arbitrator 完整性用例：`itemKeys(["arbitrator"], "p1")` 恰为 `["arbitration","rounds","queries"]`（Review Focus #3）。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web test -- nav.test.ts`
Expected: FAIL（rounds 仍在 data 组、顺序不符）

- [ ] **Step 3: 改 `buildNavSections`**

work 组在 arbitration 块之后、myRecords 块之前插入无条件 rounds 项（`{ key: "rounds", path: \`${p}/rounds\`, labelKey: "layout.navRounds" }`）；data 组改为：PM_ADMIN 先 push querySets，再无条件 push queries；删除 data 组原 rounds 行。其余（角色常量、admin/settings 组）不动。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter web test -- nav.test.ts`
Expected: PASS（全部用例）

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/utils/nav.ts packages/web/src/utils/nav.test.ts
git commit -m "feat(web): move rounds into work nav section ahead of data group"
```

---

### Task 2: 术语统一（13 个 value）+ 术语守卫测试

**Files:**
- Modify: `packages/web/src/locales/zh-CN.ts`（13 个 value）
- Test: `packages/web/src/locales/terminology.test.ts`（新建）

**Interfaces:**
- Consumes: 无。
- Produces: 术语守卫测试 `terminology.test.ts`——Task 4 将向其中追加副标题断言；`dig(messages, path)` 辅助函数供本文件内复用。

- [ ] **Step 1: 写守卫测试（先失败）**

新建 `terminology.test.ts`：默认导入 `./zh-CN`，用 `dig(obj, "a.b.c")` 按路径取值，断言 13 个 key 的精确值：

| path | 期望 value |
| --- | --- |
| `layout.navRounds` | `评测轮次` |
| `layout.navGolden` | `黄金题库` |
| `page.myRecords.colGrade` | `我的判分` |
| `page.projectDetail.roundWizard.judging.modeLlmPanel` | `双 LLM 判分` |
| `page.projectDetail.roundWizard.judging.configALabel` | `LLM 配置 A` |
| `page.projectDetail.roundWizard.judging.configBLabel` | `LLM 配置 B` |
| `page.roundDetail.invalidations.rejudge` | `重新判分` |
| `page.roundDetail.invalidations.reasonDialogHint` | `豁免后，所选比对对将直接以旧标签值定稿，不再重新判分。` |
| `page.performance.raters.colOverturned` | `被仲裁翻案率` |
| `page.performance.llmJudges.colOverturned` | `被翻案率` |
| `page.rounds.title` | `评测轮次` |
| `page.projectDetail.rounds.create` | `新建评测轮次` |
| `page.projectDetail.roundWizard.title` | `新建评测轮次` |

另两条用例：禁用词扫描（`JSON.stringify(messages)` 不含 `评审`/`推翻`/`打分`/`金标题库`）；简写保留（`page.roundDetail.title === "轮次详情"`，Review Focus #2）。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web test -- terminology.test.ts`
Expected: FAIL（13 个值未改）

- [ ] **Step 3: 改 `zh-CN.ts` 13 个 value**

按上表逐字替换（位置：L14 navRounds、L16 navGolden、L446 colGrade、L586/588/589 judging、L293/298 invalidations、L860/877 performance、L433 rounds.title、L493 create、L508 roundWizard.title——行号以现状为准，按 key 查找）。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter web test -- terminology.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/locales/zh-CN.ts packages/web/src/locales/terminology.test.ts
git commit -m "feat(web): unify terminology around 评测轮次/黄金题库/判分/翻案"
```

---

### Task 3: 主页内容刷新

**Files:**
- Modify: `packages/web/src/locales/zh-CN.ts`（`page.landing` 段：heroSub、flow、features、deployTitle、heroDemoNote）
- Modify: `packages/web/src/pages/LandingPage.vue`（仅 `.flow` 网格 CSS，L320）
- Test: `packages/web/src/landing-content.test.ts`（新建，与 `landing-cta.test.ts` 同目录同级）

**Interfaces:**
- Consumes: Task 2 的 `dig` 模式（本文件自带一份，不跨文件导入）。
- Produces: 无（页面模板经 `tm("page.landing.flow")` 自动消费新数组，无需改模板）。

- [ ] **Step 1: 写内容测试（先失败）**

新建 `landing-content.test.ts`，断言：
- `page.landing.flow` 长度 6 且 `flow[1].title === "抽样建集"`；
- `page.landing.features` 长度 10，titles 含 `数据可见性` 与 `查询集抽样`；
- `heroSub` 含 `查询集抽样`；
- `deployTitle` 含 `单 Worker` 且不含 `五条命令`；
- `heroDemoNote`、`layout.demoBanner`、`page.landing.footerDemoNote` 三处均含 `03:17 (UTC)`（Review Focus #5）。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web test -- landing-content.test.ts`
Expected: FAIL（flow 5 项、features 8 项等）

- [ ] **Step 3: 改 landing 文案与网格**

`zh-CN.ts` `page.landing` 段：
- `heroSub` → `QueryJudge 把查询集抽样、双盲双评、专家仲裁、黄金题质控与 LLM 评分员产品化，让高质量离线搜索测评成为日常。`
- `flow` 第 2 位插入 `{ title: "抽样建集", desc: "随机 / 分层 / PPS 从查询库抽样，seed 可复现，集合跨轮复用。" }`，其余 5 项不动。
- `features` 在「指标报表」后插入 `{ title: "数据可见性", desc: "标注员有我的记录；管理员按人 / 按轮次下钻判定明细，查询结果按轮次浏览。" }`，在「搜索源接入」后插入 `{ title: "查询集抽样", desc: "随机 / 分层 / PPS 三种抽样，seed 可复现；评测轮次直接从集合取查询。" }`。
- `deployTitle` → `Cloudflare 原生，单 Worker 全栈自部署`。
- `heroDemoNote` 尾部 `数据每日重置` → `数据每日 03:17 (UTC) 重置`。

`LandingPage.vue`：`.flow` 的 `grid-template-columns: repeat(5, 1fr)` → `repeat(3, 1fr)`（≤900px 媒体查询维持 2 列不动）。

- [ ] **Step 4: 跑测试确认通过 + 构建走查**

Run: `pnpm --filter web test -- landing-content.test.ts` → PASS
Run: `pnpm --filter web build` → 成功；`pnpm --filter web dev` 目测主页：桌面 3×2 流程、10 卡两列、移动端 2 列（Review Focus #4）。

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/locales/zh-CN.ts packages/web/src/pages/LandingPage.vue packages/web/src/landing-content.test.ts
git commit -m "feat(web): refresh landing content for query sets and data visibility"
```

---

### Task 4: 四处页面副标题

**Files:**
- Modify: `packages/web/src/locales/zh-CN.ts`（新增 4 个 key）
- Modify: `packages/web/src/styles/tokens.css`（新增全局 `.page-subtitle`）
- Modify: `packages/web/src/pages/RoundsPage.vue`（h1 L76 后）、`QueriesPage.vue`（h1 L124 后）、`QuerySetsPage.vue`（**仅列表视图** h1 L234 后）、`GoldenBankPage.vue`（`.page-header-left` 内 h1 L268 后）
- Test: `packages/web/src/locales/terminology.test.ts`（追加 describe）

**Interfaces:**
- Consumes: Task 2 的 `dig` 辅助函数。
- Produces: 4 个新 i18n key——`page.rounds.subtitle` / `page.queries.subtitle` / `page.querySets.subtitle` / `page.goldenBank.subtitle`；全局 class `.page-subtitle`。

- [ ] **Step 1: 追加失败测试**

`terminology.test.ts` 新增 describe「页面副标题」，断言 4 个新 key 的精确值：

| key | value |
| --- | --- |
| `page.rounds.subtitle` | `每一轮＝一次完整的判分与指标计算，可跨轮对比` |
| `page.queries.subtitle` | `项目内全部查询，支持 CSV / JSONL 导入与自动去重` |
| `page.querySets.subtitle` | `从查询库抽样的可复用查询子集，供评测轮次直接取用` |
| `page.goldenBank.subtitle` | `人工维护的标准答案题，用于准入考试、任务内混入与 LLM 校准` |

Run: `pnpm --filter web test -- terminology.test.ts` → FAIL（key 不存在）

- [ ] **Step 2: 加 key、样式与模板**

- `zh-CN.ts`：在对应段各加上表一行（`page.rounds` 段现仅 title 一个 key；`page.queries`、`page.querySets`、`page.goldenBank` 段同理插入）。
- `tokens.css` 追加：`.page-subtitle { margin: 4px 0 0; font-size: 13px; color: var(--ink-soft); }`
- 四个页面模板在 h1 后加 `<p class="page-subtitle">{{ t("<key>") }}</p>`；GoldenBankPage 放在 `.page-header-left` 内 h1 之后；**QuerySetsPage 只改列表视图 header**（Review Focus #1）。

- [ ] **Step 3: 验证**

Run: `pnpm --filter web test -- terminology.test.ts` → PASS
Run: `grep -c "page-subtitle" packages/web/src/pages/QuerySetsPage.vue` → 恰为 `1`
Run: `pnpm --filter web build` → 成功

- [ ] **Step 4: Commit**

```bash
git add packages/web/src/locales/zh-CN.ts packages/web/src/locales/terminology.test.ts packages/web/src/styles/tokens.css packages/web/src/pages/RoundsPage.vue packages/web/src/pages/QueriesPage.vue packages/web/src/pages/QuerySetsPage.vue packages/web/src/pages/GoldenBankPage.vue
git commit -m "feat(web): add page subtitles disambiguating core concepts"
```

---

### Task 5: README 修正 + CHANGELOG 1.3.0 + 发布

**Files:**
- Modify: `README.md`（L13）
- Modify: `CHANGELOG.md`（[Unreleased] → [1.3.0]）

**Interfaces:**
- Consumes: Task 1–4 全部完成。
- Produces: tag `v1.3.0`（CI 触发 demo 部署）。

- [ ] **Step 1: README L13**

「查看查询集与轮次」→「查看查询库与评测轮次」（标注员对查询集实为 403，文档对齐实现）。

- [ ] **Step 2: CHANGELOG**

`## [Unreleased]` 改为 `## [1.3.0] - 2026-12-02`，其下原有「查询集与抽样」内容保留，并在该版本块顶部新增一节：

```markdown
### Demo 主页 · 导航 · 术语

- 主页信息刷新：流程 5→6 步（新增「抽样建集」）、特性卡 8→10（新增「数据可见性」「查询集抽样」）、部署表述改为「单 Worker 全栈自部署」、demo 重置口径三处统一为 03:17 (UTC)
- 导航重排：「评测轮次」提入工作组（标注台/仲裁台/评测轮次/我的记录/准入考试），数据组重排为 查询集/查询库
- 术语统一：评测轮次 / 黄金题库 / 判分·判定 / 翻案（13 处文案 + 守卫测试），4 处页面副标题（评测轮次/查询库/查询集/黄金题库）
- 修复 README 标注员可见范围描述（查询集实为 PM/admin）
```

- [ ] **Step 3: 全量验证**

Run: `pnpm -r test` → 全绿
Run: `pnpm --filter web build` → 成功

- [ ] **Step 4: Commit + 发布（需用户确认后执行）**

```bash
git add README.md CHANGELOG.md
git commit -m "docs: readme rater visibility fix and changelog for 1.3.0"
git push
git tag v1.3.0 && git push origin v1.3.0   # 触发 CI：测试 → 构建 → wrangler deploy --env demo
```

发布后走查 <https://queryjudge.wangzixin1113.workers.dev>：主页 6 步流程与 10 张特性卡、demo-admin 侧边导航（工作组含评测轮次）、4 处副标题。

---

## Self-Review 记录

- **Spec 覆盖**：设计文档 §1 导航→Task 1；§2 主页→Task 3；§3 术语 13 值→Task 2；§4 副标题→Task 4；§5 README→Task 5；测试与验证→各 Task Step + Task 5 Step 3。无遗漏。
- **类型/接口一致**：`dig` 在 Task 2 定义、Task 4 复用（同文件）；`buildNavSections` 签名不变，AppLayout 无需改；4 个副标题 key 在测试与模板中逐字一致。
- **比例**：计划为决策与精确值，未誊写实现代码；模板插入位置以行号+结构描述，实现者一次可写对。
