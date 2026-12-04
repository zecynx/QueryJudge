# AI 优先 Landing（P3）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** 把公开 Landing 从“人工流程介绍”重做为“AI 跑量、人判边缘”的深色控制台式页面，复用 P0/P1/P2 的 tokens 与数据组件，最后再执行 API Token 入口任务。

**Architecture:** 单页静态营销页，不新增后端/接口。Landing 根节点使用 `.dark-surface` 进入深色 token 作用域；Hero 用新的 `HeroCascade` 静态运行面板替代旧的 `HeroJudge` 交互判分卡；报告区复用 `CoverageBar`/`CascadeFunnel`。CTA 继续复用 `resolveLandingCta` 与 demo 登录逻辑。

**Tech Stack:** Vue 3.5、TypeScript、Vite 7、vue-i18n、现有 `src/ui` patterns、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-04-ai-first-ui-design.md`

## Global Constraints

- 不改后端/API；不改 `resolveLandingCta` 行为。
- Landing 使用 `.dark-surface`，不全局给 `html` 加 `dark`（登录后应用才用 `html.dark`）。
- 颜色只来自 tokens：近黑底、靛蓝交互、0–3 热力；状态色只做状态。
- 字体：Inter 正文/标题 + IBM Plex Mono 数字；直角；无渐变、无同款圆角卡片堆叠。
- 文案中文、主动语态、具体；禁用「评审」「推翻」「打分」；「评分」仅角色名。
- 动效只保留一个页面载入的 cascade 条展开；尊重 `prefers-reduced-motion`。
- 响应式：<960 单列；Hero 面板在窄屏下置于文案之后。
- 全量测试 + build 通过再提交。

## Review Focus

1. 首屏 5 秒内能读懂“AI 级联是默认，人工只处理边缘”。
2. 深色下无白底白字/低对比度；Landing 与登录后应用视觉连续。
3. CTA 在 demo/self-hosted/已登录/未初始化四种状态下仍正确。
4. 旧 Landing 内容测试按新内容更新，不留下失效断言。
5. 窄屏 Hero 不溢出，模式阶梯可读。

---

### Task 1: Landing 重做 + HeroCascade

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`
- Create: `packages/web/src/components/landing/HeroCascade.vue`
- Delete: `packages/web/src/components/landing/HeroJudge.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-content.test.ts`
- Modify: `packages/web/src/landing-cta.test.ts`（仅当 CTA 行为不变则不动）
- Modify: `packages/web/src/pages/pageSubtitles.test.ts`（如 landing 断言受影响）

**Content / structure:**
- Nav：QueryJudge / 「评测方式」「运行台」「GitHub」/ demo 或 login CTA。
- Hero：h1「AI 跑量，人判边缘。」；sub 说明 AI 级联默认、低置信/重点类目/审计样本升级、双盲/仲裁/黄金题仍在；CTA；右侧 `HeroCascade`。
- `HeroCascade` 静态面板：
  - 顶部：示例运行 · 第 2 轮 · 1,284 对
  - 三段：主力模型全量 1,284 → 单票定稿 1,118（87%）→ 升级 166（13%：置信度 102 / 重点类目 41 / 审计 23）
  - 底部：兜底复评 166 → 双票一致 147 / 人工仲裁 19；token 节省 64%
  - 一行 AI reason 示例：「52 寸、白色、带灯、带遥控：4/4 满足」
- 模式阶梯：4 行（AI 级联默认 / AI 双评 / AI+人 / 双人评），每行：名称、一句说明、人力投入条（0–100%）、适用场景。
- 报告区「一轮评测，长这样」：KPI 行 + `CoverageBar` + `CascadeFunnel` + 一句「每个数字可下钻到判定明细」。
- 怎么跑：3 步（接入搜索源 → 建轮次（默认 AI 级联）→ 运行台处理升级/仲裁）。
- 能力区：6 项（校准门禁、黄金题、盲仲裁、增量复用、指标钻取、API/MCP），2 列规则列表，不用同款卡片。
- 部署区：单 Worker / D1 / Queues / AGPL；GitHub。
- Footer：GitHub · AGPL · demo reset note。

**i18n:** 替换/新增 `page.landing` 下字段；保留 CTA/demo 字段。删除仅 HeroJudge 使用的 `hero.*` key（若无引用）。

- [ ] **Step 1: 更新 `landing-content.test.ts`** 为新内容断言：heroSub 含「AI 级联」；模式阶梯 4 项且顺序为 cascade/panel/humanLlm/human；flow 3 步；features 6 项；deploy 含「单 Worker」；demo reset 三处一致。
- [ ] **Step 2: 先跑测试看失败** — `pnpm --filter web exec vitest run src/landing-content.test.ts`
- [ ] **Step 3: 实现 HeroCascade + LandingPage + locale**；删除 HeroJudge。
- [ ] **Step 4: 视觉/响应式自查** — 1440 与 900 宽度；无白底白字；CTA 四态逻辑不变；`prefers-reduced-motion`。
- [ ] **Step 5: 全量验证** — `pnpm --filter web test` + `pnpm --filter web build`。
- [ ] **Step 6: Commit** — `feat(web): rebuild landing around AI cascade`.

---

### Task 2: P3 收口 + API Token 入口

执行 P2 计划中的 Task 9（API Token 左侧 AI 入口 + 用途/使用方式说明），并做最终 P3 视觉复查。

- [ ] AI 分组新增 `tokens`，所有登录用户可见；AI 评分员仍 PM/admin。
- [ ] ApiTokensPage 顶部加「它是什么 / 怎么用 / 安全边界」三段说明 + curl/MCP 示例。
- [ ] 全量测试 + build + guard + 手工暗色走查。
- [ ] Commit — `feat(web): surface API tokens in AI navigation with usage guide`.

---

## Self-Review

- **Spec coverage:** P3 Landing 深色、AI 优先叙事、模式阶梯、报告示例；API Token 入口与说明在 Task 2。
- **Placeholder scan:** 无 TBD；所有数据为明确标注的静态示例。
- **Type consistency:** 复用 `CoverageBar`/`CascadeFunnel` 的现有 props；CTA 继续用 `resolveLandingCta`。
- **Review Focus tests:** 内容测试覆盖模式/flow/features/deploy；CTA 测试保持；视觉与窄屏由手工走查补足。
