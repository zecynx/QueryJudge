# Landing Page 重定位实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 Landing Page 按已确认大纲重做:以 `HAI 协同评测` 为核心概念,用概念视觉呈现判定流程与指标结果,质控与 AI 支持独立成板块,去除内部术语与 Cloudflare 绑定文案。

**Architecture:** 仅改 `packages/web` 前端:重写 `zh-CN.ts` 的 `landing` 文案段;新增两个概念视觉组件(HeroBoard、ResultsShowcase);重组 `LandingPage.vue` 板块结构。不做后端改动。

**Tech Stack:** Vue 3 + vue-i18n + Vitest(happy-dom)。

**Spec:** `docs/superpowers/specs/2026-12-05-landing-repositioning-design.md`(大纲已确认;视觉概念见 spec「视觉概念」)

## Global Constraints

- **视觉完成度优先**:本页是宣传包装,概念视觉要做到可截图对外展示的水准;产品功能对齐可以后续迭代。
- 板块标题为功能性描述,逐字使用 spec 中的标题;禁止"凭什么""汇报"等表达。
- `HAI` 为固定缩写(Human-AI Interaction):首屏首次出现用完整 `Human-AI`,板块标题与简称场景用 `HAI 协同评测`(全大写)。
- landing 段文案禁止出现:`定稿`、`升级`、`兜底`;全 locale 禁用词仍为 `评审 / 推翻 / 打分 / 金标题库`(terminology.test.ts 全局扫描)。
- 概念视觉中的指标数字为示例,**必须**在组件内标注 `示例数据`;未实现功能只允许以 `Coming soon` 标注出现(AI 分析报告)。
- 视觉沿用现有 App token(`--bg / --surface / --line / --accent / --font-mono`),不新增字体、不引入圆角卡片或装饰性渐变。
- 主 CTA 逻辑不变(`resolveLandingCta` / `enterAs` 不动),仅改文案与板块结构。
- 测试命令均在 `packages/web` 下:`pnpm test`、`pnpm build`。

## Review Focus

1. **概念视觉冒充真实数据**:示例指标必须渲染 `示例数据` 标注;Task 2 测试断言该文案存在,Task 4 走查确认可见。
2. **非 demo 实例的 CTA 回归**:板块重排不得改动 `resolveLandingCta` 分支;`landing-cta.test.ts` 全绿作为回归证据。
3. **移动端指标板溢出**:结果板在 375px 下不得撑破页面,表格区允许横向滚动;Task 3 含样式检查,Task 4 走查 375/640/960/1280 四档。
4. **首屏动效可访问性**:判定台载入序列在 `prefers-reduced-motion: reduce` 下必须静态呈现;Task 2 实现、Task 4 验证。
5. **文案键缺失导致渲染空白**:locale 键与模板逐一对齐;Task 1 测试遍历新键,Task 3 以构建验证。
6. **未使用的 import 残留**:删除静态报告后 `CascadeFunnel / CoverageBar` 等 import 必须清理;Task 3 以 `pnpm build` 验证。

---

### Task 1: 重写 landing 文案(locale)并更新内容测试

**Files:**
- Modify: `packages/web/src/locales/zh-CN.ts`(`page.landing` 段,约 1372–1501 行)
- Test: `packages/web/src/landing-content.test.ts`

**Interfaces:**
- Produces(供 Task 2/3 使用的新键):
  - `heroEyebrow` / `heroTitle` / `heroSubLines: string[]`(两句副文案,替代原 `heroSub`)
  - `heroBoard: { head, query, aiLabel, reviewLabel, reviewNote, metricsLabel, ndcg, precision, mrr, sampleBadge }`(替代 `heroCascade`)
  - `painsTitle` / `pains: { title, desc }[]`(3 条)
  - `flowTitle` / `flowNote` / `flow: { title, desc }[]`(3 步,第 3 步为"处理复核与仲裁")
  - `modesTitle` / `modesNote` / `modes`(键不变,desc 去术语化;`modesTitle = "HAI 协同评测"`)
  - `resultsTitle` / `resultsNote` / `resultsSampleNote` / `resultsRoundA` / `resultsRoundB` / `resultsQuery` / `resultsDelta` / `resultsDrillNote`
  - `qcTitle` / `qc: { title, desc }[]`(4 条)
  - `aiTitle` / `aiNote` / `aiComingSoon` / `ai: { title, desc, comingSoon? }[]`(5 条,第 5 条 `AI 分析报告` 带 `comingSoon: true`)
  - `deployTitle` / `deployNote` / `footerCta` / `footerNote`
  - 导航新增 `navResults` / `navQc` / `navAi`;`navModes` 文案改为"HAI 协同评测";删除 `navRuns`
- 删除键:`heroSub`、`heroCascade`、`reportTitle` / `reportNote` / `report.*`、`featuresTitle` / `featuresNote` / `features`。
- 具体文案逐字取自 spec「页面结构与文案」。

- [ ] **Step 1: 重写失败测试**

将 `landing-content.test.ts` 的 describe 改为 "landing content (repositioning)",断言:
- `heroTitle === "AI 驱动的搜索相关性评估"`;`heroSubLines` 长度 2,第一句含"Human-AI 协同评测",不含"全量判定"。
- `heroBoard.sampleBadge === "示例数据"`;`heroBoard.ndcg === "NDCG@10"`。
- `painsTitle === "搜索评测的常见痛点"`,`pains` 长度 3。
- `modesTitle === "HAI 协同评测"`;`modesNote === "默认 AI 级联；其余模式在自动化、质量保障与成本之间灵活取舍。"`;modes 顺序与 humanLoad 梯度断言保留原样。
- `resultsTitle === "评测结果与多轮对比"`;`resultsSampleNote === "示例数据"`;`resultsDrillNote` 含"下钻"。
- `qcTitle === "评测质量控制"`,`qc` 长度 4,标题依次为 `校准门禁 / 黄金题持续监测 / 双盲与盲仲裁 / 审计抽样`。
- `aiTitle === "AI 支持"`,`aiNote === "降低评测成本"`,`aiComingSoon === "Coming soon"`,`ai` 长度 5,标题依次为 `AI 级联 / 多模型评测员 / 增量复用 / 开放 API 与 MCP / AI 分析报告`,且仅第 5 条 `comingSoon === true`。
- `deployTitle === "部署与开源"`;`deployNote` 含 "SQLite" 与 "PostgreSQL",不含 "单 Worker"。
- landing 段 JSON 不含 `定稿`、`升级`、`兜底`。
- demo 重置文案一致性用例保留不动。

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/landing-content.test.ts`
Expected: FAIL(新键不存在 / 旧文案不符)

- [ ] **Step 3: 重写 locale**

按 spec 逐字填写新键,删除废弃键。要点:
- `heroSubLines = ["搭建 Human-AI 协同评测机制，按场景决定 AI 与测评人员如何分工。", "校准、双盲与仲裁机制保障结果可信，每一轮产出可对比的量化指标。"]`
- `heroBoard`:head `示例运行 · 第 2 轮`;query `52 寸白色风扇`;aiLabel `AI 判定`;reviewLabel `人工复核`;reviewNote `低置信样本转人工`;metricsLabel `本轮指标`;ndcg `NDCG@10`;precision `Precision@10`;mrr `MRR`;sampleBadge `示例数据`。
- `resultsSampleNote = "示例数据"`;`resultsRoundA = "第 1 轮"`;`resultsRoundB = "第 2 轮"`;`resultsQuery = "关键词"`;`resultsDelta = "环比"`。
- `footerCta = "进入演示"`;`footerNote` 保留演示账号与重置说明的引导语(演示账号详情仍用 `heroDemoNote`)。

- [ ] **Step 4: 运行确认通过 + 全量术语回归**

Run: `cd packages/web && pnpm vitest run src/landing-content.test.ts src/locales/terminology.test.ts`
Expected: PASS(新文案不得含"打分/评审"等禁用词)

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/locales/zh-CN.ts packages/web/src/landing-content.test.ts docs/superpowers/specs/2026-12-05-landing-repositioning-design.md docs/superpowers/plans/2026-12-05-landing-repositioning.md
git commit -m "feat(web): reposition landing copy around human-AI collaboration"
```

---

### Task 2: 概念视觉组件(HeroBoard + ResultsShowcase)

**Files:**
- Create: `packages/web/src/components/landing/HeroBoard.vue`(替代 `HeroCascade.vue`)
- Create: `packages/web/src/components/landing/ResultsShowcase.vue`
- Delete: `packages/web/src/components/landing/HeroCascade.vue`(确认仅 LandingPage 引用后删除)
- Test: `packages/web/src/components/landing/landingVisuals.test.ts`(新建)

**Interfaces:**
- Consumes: Task 1 的 `page.landing.heroBoard.*`、`page.landing.results*` 键。
- Produces:
  - `<HeroBoard />`:无 props。查询 → 排名结果(0–3 判定徽标)→ 人工复核标注 → 指标条;含 `示例数据` 徽标。
  - `<ResultsShowcase />`:无 props。总体 NDCG@10 / Precision@10 / MRR + 第 1 轮 vs 第 2 轮对比 + 3 行关键词环比表;含 `示例数据` 徽标。

- [ ] **Step 1: 写失败测试**

`landingVisuals.test.ts`(happy-dom 挂载):
- HeroBoard:渲染 `52 寸白色风扇`、四个判定等级徽标 `3/2/1/0`、`人工复核`、`NDCG@10`、`示例数据`。
- ResultsShowcase:渲染 `NDCG@10`、`Precision@10`、`MRR`、`第 1 轮`、`第 2 轮`、至少 3 个关键词行、`示例数据`。
- 两组件文本不含 `定稿`、`升级`、`兜底`。

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingVisuals.test.ts`
Expected: FAIL(组件不存在)

- [ ] **Step 3: 实现 HeroBoard**

按 spec「视觉概念」实现:
- 面板为 1px 细线框架,内部模拟一条查询的判定流:查询文本 → 4 条排名结果(每条带 0–3 grade 徽标,用现有 grade 语义色)→ 其中一条标记"置信度不足 → 人工复核"(accent 色)→ 底部指标条(NDCG@10 / Precision@10 / MRR)。
- 右上角 `示例数据` 徽标(等宽小字,低调)。
- 载入序列:仅一次,结果行依次点亮(80–120ms 间隔);`@media (prefers-reduced-motion: reduce)` 下无动画、全部直接可见。
- 数字使用 `--font-mono` + `font-variant-numeric: tabular-nums`。

- [ ] **Step 4: 实现 ResultsShowcase**

- 顶部三个总体指标(等宽大数字),旁边用箭头/百分比展示 `第 1 轮 → 第 2 轮` 环比。
- 下方关键词指标表:3 行(无线降噪耳机 / 52 寸白色风扇 / 儿童保温杯),列为 NDCG@10、Precision@10、MRR、环比;涨跌用现有语义色,箭头 + 百分比同时出现(不只靠颜色)。
- 右上角 `示例数据` 徽标;表格外层 `overflow-x: auto`,375px 下横向滚动。
- 示例数值(组件内常量):第 1 轮 NDCG@10 0.612 / 第 2 轮 0.658;Precision@10 0.74 → 0.81;MRR 0.69 → 0.72;三行 query 各含两组指标与环比。

- [ ] **Step 5: 运行测试通过 + 构建**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingVisuals.test.ts && pnpm build`
Expected: PASS;构建通过。

- [ ] **Step 6: 视觉自检(设计评审)**

`cd packages/web && pnpm dev`,浏览器分别以 1280 / 960 / 375 宽度截图两个组件所在区域;对照 spec「视觉概念」检查:细线框架、判定刻度是否清晰、动效是否只出现一次、是否存在通用 SaaS 卡片感。不达标则调整后重跑 Step 5。

- [ ] **Step 7: Commit**

```bash
git add packages/web/src/components/landing packages/web/src/components/landing/landingVisuals.test.ts
git commit -m "feat(web): add human-AI collaboration board and results showcase visuals"
```

---

### Task 3: 重组 LandingPage.vue 结构

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`(script 与 template;style 增量)
- Test: `packages/web/src/landing-nav.test.ts`

**Interfaces:**
- Consumes: Task 1 全部新 locale 键;Task 2 `HeroBoard`、`ResultsShowcase`。
- Produces: 板块 id 契约 `pains / how / modes / results / qc / ai / deploy`;导航锚点 `modes / results / qc / ai`。

- [ ] **Step 1: 更新导航测试(失败先行)**

- `navTargets` 期望改为 `["modes", "results", "qc", "ai"]`,锚点存在性断言保留;`sectionIds` 不含 `"report"` 的断言保留。
- scroll-margin 三条响应式断言保留不动。

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/landing-nav.test.ts`
Expected: FAIL(navTargets 仍为新结构前的值)

- [ ] **Step 3: 重排 template**

按 spec 大纲顺序:
1. **Hero**:`heroSubLines` 用 `v-for` 渲染;右侧改为 `<HeroBoard />`;CTA 与 demo 逻辑原样保留。
2. **痛点** `<section id="pains" class="section">` index 01:`painsTitle` + 三卡片(复用 `capabilities` 样式模式,但按 spec 视觉概念做细线分隔,不加卡片底色)。
3. **怎么工作** `<section id="how" class="section">` index 02:`flowTitle` + 三步;随后 `<section id="modes">` HAI 协同评测 ladder 原结构。此板块不放示意图。
4. **结果** `<section id="results" class="section">` index 03:`resultsTitle` / `resultsNote` + `<ResultsShowcase />` + `resultsDrillNote`。**删除整个静态报告块**(`kpis` / `coverageSegments` / `funnelStages` 及其 template 与 script)。
5. **质量控制** `<section id="qc" class="section">` index 04:`qcTitle` + `qc` 四卡片(细线两列,沿用 capabilities 结构)。
6. **AI 支持** `<section id="ai" class="section">` index 05:`aiTitle` / `aiNote` + `ai` 五卡片;`item.comingSoon` 为真时渲染 `aiComingSoon` 徽标(复用 `mode-default` 徽标样式)。
7. **部署** `<section id="deploy" class="section section--deploy">` index 06:`deployTitle` / `deployNote`;`deployStack` 改为 `["SQLite", "PostgreSQL", "Cloudflare", "Node.js", "AGPL-3.0"]`;GitHub 链接保留。
8. **页脚**:新增主 CTA 区(`footerCta` + 复用现有 demo/console 按钮逻辑),`footerDemoNote` 保留。

- 导航四个锚点:`HAI 协同评测` / `评测结果` / `质量控制` / `AI 支持`。
- 删除 script 中静态报告数据与未用 import(`CascadeFunnel`、`CoverageBar`);删除 `HeroCascade` 引用,改用 `HeroBoard`。

- [ ] **Step 4: 样式与响应式**

- 结果板块:`ResultsShowcase` 通栏容器,无额外卡片包裹;960px 以下保持单栏。
- 痛点/质控/AI 三板块统一两列细线网格,640px 下单列。
- 页脚 CTA 区在 640px 下按钮全宽。
- 确认 `section[id]` 三条 scroll-margin 规则仍在原媒体查询内。

- [ ] **Step 5: 全量测试 + 构建**

Run: `cd packages/web && pnpm test && pnpm build`
Expected: 全绿(含 `landing-cta.test.ts`、`demo.test.ts` 回归);构建无未使用导入/键缺失错误。

- [ ] **Step 6: Commit**

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/landing-nav.test.ts packages/web/src/locales/zh-CN.ts packages/web/src/landing-content.test.ts
git commit -m "feat(web): restructure landing with concept visuals and dedicated sections"
```

---

### Task 4: 视觉走查与整体验证

**Files:** 无新增(走查修复归入对应文件)

- [ ] **Step 1: 整页视觉走查**

dev server 打开 `/`,按 spec 大纲核对:8 个板块顺序、标题逐字一致、无"定稿/升级/兜底/单 Worker"、示例数据徽标可见、四个导航锚点跳转且不被 sticky nav 遮挡。对照 spec「视觉概念」做一次设计自评:首屏是否有一个明确的记忆点;是否存在模板化的 SaaS 卡片感;删掉一个多余装饰。

- [ ] **Step 2: 响应式走查**

1280 / 960 / 640 / 375:概念面板不溢出、判定台在窄屏可读、结果表横向滚动、卡片网格正确折行。

- [ ] **Step 3: 动效与可访问性**

系统开启"减弱动态效果"后刷新:判定台无动画、内容完整;键盘 Tab 可依次聚焦导航与 CTA,焦点样式可见。

- [ ] **Step 4: demo / 非 demo 两种 CTA 状态走查**

demo 实例:首屏与页脚均可用管理员身份一键进入;非 demo 实例:CTA 回退为登录/控制台,无报错。

- [ ] **Step 5: 最终全量验证**

Run: `cd packages/web && pnpm test && pnpm build`
Expected: 全绿。走查修复单独 commit:`fix(web): landing polish after visual review`。
