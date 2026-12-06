# Landing HAI 口径与 02 查询集名称修正 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修正 landing 页 02 的查询集名称，并把 03 改成一张准确区分「常规判定 / 人工仲裁」的四模式对比板，同时把桌面高度压回 720px 以内。

**Architecture:** 先补 locale 数据与失败测试，再重写 `ModeGrid.vue` 为行式矩阵；`FlowConsole.vue` 只换查询集名称。判定口径以 `docs/2026-11-25-search-relevance-evaluation-design.md` §4.4 与 `docs/superpowers/specs/2026-12-02-llm-cascade-design.md` 为准。

**Tech Stack:** Vue 3 + vue-i18n + Vitest/happy-dom；纯 HTML/CSS，不新增依赖。

**Spec:** `docs/superpowers/specs/2026-12-06-landing-hai-accuracy-design.md`

## Global Constraints

- 不新增运行时依赖、图片、插画库或滚动动画。
- 保留七个章节与 `01–07` 编号；只改 02 与 03。
- PostgreSQL 文案、部署区、结果区、Hero 文案不动。
- 四种模式的分歧都进入人工盲仲裁；「人工 0」只表示常规判定没有人工票。
- 常规判定条只表示常规票源，不把仲裁混进比例。
- 装饰性比例条/点阵 `aria-hidden`，文字承载等价信息。
- 1440×900 下 03 目标 ≤720px；1024 下目标 ≤700px；375px 无横向溢出。

## Review Focus

- **AI 级联 / AI 双评被误写成没有人工**：两行都必须出现「仲裁」，且「人工角色」列与常规比例条分离。
- **常规票源与仲裁量混淆**：AI 级联、AI 双评的常规条必须是 `100/0`；AI + 人 `50/50`；双人评 `0/100`。
- **961–1024px 文字挤压**：「升级分歧仲裁 · 故障降级」「校准 · 兜底 · 抽检」不得把页面撑宽。
- **375px 长文本**：板底说明与「升级分歧仲裁 · 故障降级」必须换行，不裁切。
- **可访问性**：点阵/比例条 `aria-hidden`，等级文字可见；矩阵内无按钮或 focusable。

---

### Task 1: 02 查询集名称

**Files:**
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/components/landing/FlowConsole.vue`
- Test: `packages/web/src/components/landing/landingFlow.test.ts`
- Test: `packages/web/src/landing-content.test.ts`

**Interfaces:**
- Produces: `page.landing.caseQuerySetName: "耳机类目 · 核心查询集"`.
- Produces: `.console-set-name` 在接入步骤展示集合名；建轮次 `.console-field strong` 使用同一名称。

- [ ] **Step 1: 写失败断言**

在 `landingFlow.test.ts` 的 chips 断言后加入：

```ts
expect(el.textContent).toContain("耳机类目 · 核心查询集");
const setField = el.querySelector<HTMLElement>(".console-field");
expect(setField?.querySelector("strong")?.textContent).toBe("耳机类目 · 核心查询集");
```

在 `landing-content.test.ts` 的「frames the page as one sample headphone case」用例中加入：

```ts
expect(landing.caseQuerySetName).toBe("耳机类目 · 核心查询集");
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingFlow.test.ts src/landing-content.test.ts`

Expected: FAIL — 缺少 `caseQuerySetName`，建轮次字段仍是 `无线降噪耳机`。

- [ ] **Step 3: 实现**

在 `zh-CN.ts` 的 `caseQueryHead` 前加入：

```ts
caseQuerySetName: "耳机类目 · 核心查询集",
```

在 `FlowConsole.vue` 接入步骤的 `.console-label` 后加入：

```vue
<span class="console-set-name">{{ t("page.landing.caseQuerySetName") }}</span>
```

把建轮次字段的 strong 改为：

```vue
<strong>{{ t("page.landing.caseQuerySetName") }}</strong>
```

在 `.console-label` 后补 CSS：

```css
.console-set-name {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.5;
}
```

- [ ] **Step 4: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingFlow.test.ts src/landing-content.test.ts`

Expected: PASS。

- [ ] **Step 5: 全量测试并提交**

Run: `cd packages/web && pnpm test`

Expected: 全部通过。

```bash
git add packages/web/src/locales/zh-CN.ts \
  packages/web/src/components/landing/FlowConsole.vue \
  packages/web/src/components/landing/landingFlow.test.ts \
  packages/web/src/landing-content.test.ts
git commit -m "fix(web): name the landing query set"
```

---

### Task 2: HAI 对比矩阵数据、结构与组件测试

**Files:**
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/components/landing/ModeGrid.vue`
- Modify: `packages/web/src/landing-hierarchy.test.ts`
- Test: `packages/web/src/components/landing/landingModes.test.ts`
- Test: `packages/web/src/landing-content.test.ts`

**Interfaces:**
- Produces `ModeStep`: `key, name, desc, humanLoad, humanRole, quality, qualityDetail, output, outputLevel, fit`.
- Produces DOM: `.mode-board`, `.mode-board-head`, `.mode-list`, `.mode-row` ×4, `.mode-default` ×1, `.mode-routine-value`, `.mode-split-ai`, `.mode-split-human`, `.mode-human`, `.mode-quality-tag`, `.mode-quality-detail`, `.mode-output-value`, `.mode-dots .is-on`, `.mode-board-foot`.
- Consumes: `LandingIcon` 与现有 mode 图标清单。

- [ ] **Step 1: 重写组件测试**

把 `landingModes.test.ts` 改成：

```ts
import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import ModeGrid from "./ModeGrid.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(ModeGrid as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("HAI mode matrix", () => {
  it("renders four mode rows with one default badge", () => {
    const el = mount();
    const rows = [...el.querySelectorAll<HTMLElement>(".mode-row")];

    expect(rows).toHaveLength(4);
    expect(el.querySelectorAll(".mode-default")).toHaveLength(1);
    expect(el.querySelector(".mode-board-head")?.textContent).toContain("常规判定");
    expect(el.querySelector(".mode-board-head")?.textContent).toContain("人工角色");
    expect(el.querySelector(".mode-board-head")?.textContent).toContain("质量保障");
    expect(el.querySelector(".mode-board-head")?.textContent).toContain("产量");
    expect(el.querySelector(".mode-board-foot")?.textContent).toContain("分歧都进入人工盲仲裁");

    for (const row of rows) {
      expect(row.querySelector("svg")).not.toBeNull();
      expect(row.querySelector(".mode-split-track")).not.toBeNull();
      expect(row.querySelector(".mode-human")?.textContent).toBeTruthy();
      expect(row.querySelector(".mode-quality-tag")?.textContent).toBeTruthy();
      expect(row.querySelectorAll(".mode-output .mode-dots span")).toHaveLength(4);
    }
  });

  it("separates routine votes from human arbitration", () => {
    const el = mount();
    const rows = [...el.querySelectorAll<HTMLElement>(".mode-row")].map((row) => ({
      routine: row.querySelector<HTMLElement>(".mode-routine-value")?.textContent?.trim(),
      human: row.querySelector<HTMLElement>(".mode-human")?.textContent?.trim(),
      ai: row.querySelector<HTMLElement>(".mode-split-ai")?.style.width,
      person: row.querySelector<HTMLElement>(".mode-split-human")?.style.width,
    }));

    expect(rows[0]).toEqual({
      routine: "AI 100 / 人 0",
      human: "升级分歧仲裁 · 故障降级",
      ai: "100%",
      person: "0%",
    });
    expect(rows[1]).toEqual({
      routine: "AI 100 / 人 0",
      human: "全量分歧仲裁",
      ai: "100%",
      person: "0%",
    });
    expect(rows[2]).toEqual({
      routine: "AI 50 / 人 50",
      human: "常规 1 票 · 分歧仲裁",
      ai: "50%",
      person: "50%",
    });
    expect(rows[3]).toEqual({
      routine: "AI 0 / 人 100",
      human: "常规 2 票 · 专家仲裁",
      ai: "0%",
      person: "100%",
    });
  });

  it("compares quality and relative output", () => {
    const el = mount();
    const rows = [...el.querySelectorAll<HTMLElement>(".mode-row")].map((row) => ({
      quality: row.querySelector<HTMLElement>(".mode-quality-tag")?.textContent?.trim(),
      detail: row.querySelector<HTMLElement>(".mode-quality-detail")?.textContent?.trim(),
      output: row.querySelector<HTMLElement>(".mode-output-value")?.textContent?.trim(),
      on: row.querySelectorAll(".mode-output .mode-dots .is-on").length,
    }));

    expect(rows).toEqual([
      { quality: "高", detail: "校准 · 兜底 · 抽检", output: "最高", on: 4 },
      { quality: "高", detail: "双模型交叉", output: "高", on: 3 },
      { quality: "很高", detail: "人工独立判定", output: "中", on: 2 },
      { quality: "最高", detail: "双盲 · 专家仲裁", output: "低", on: 1 },
    ]);
  });
});
```

更新 `landing-content.test.ts` 的 mode 用例：`modesNote` 改为 `默认 AI 级联；四种人机分工，在质量保障与产量之间取舍。`，`humanLoad` 改为 `[0, 0, 50, 100]`，并断言 `humanRole`、`quality`、`qualityDetail`、`output`、`outputLevel` 的精确值。删除「cascade keeps a small human backstop」旧注释。

把 `landing-hierarchy.test.ts` 的 `"replaces the mode ladder with the 2x2 ModeGrid"` 用例改名为 `"replaces the mode ladder with the HAI comparison board"`，保留 `<ModeGrid` 与无 `mode-index` 断言。

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingModes.test.ts src/landing-content.test.ts src/landing-hierarchy.test.ts`

Expected: FAIL — `.mode-row`、`humanRole` 等尚不存在。

- [ ] **Step 3: 更新 locale 数据**

把 `zh-CN.ts` 的 `modesNote` 改为：

```ts
modesNote: "默认 AI 级联；四种人机分工，在质量保障与产量之间取舍。",
```

把 `modes` 四项改为：

```ts
{
  key: "cascade",
  name: "AI 级联",
  desc: "主力全量",
  humanLoad: 0,
  humanRole: "升级分歧仲裁 · 故障降级",
  quality: "高",
  qualityDetail: "校准 · 兜底 · 抽检",
  output: "最高",
  outputLevel: 4,
  fit: "日常回归",
},
{
  key: "panel",
  name: "AI 双评",
  desc: "双模型各一票",
  humanLoad: 0,
  humanRole: "全量分歧仲裁",
  quality: "高",
  qualityDetail: "双模型交叉",
  output: "高",
  outputLevel: 3,
  fit: "上线前",
},
{
  key: "humanLlm",
  name: "AI + 人",
  desc: "AI + 人工各一票",
  humanLoad: 50,
  humanRole: "常规 1 票 · 分歧仲裁",
  quality: "很高",
  qualityDetail: "人工独立判定",
  output: "中",
  outputLevel: 2,
  fit: "新类目",
},
{
  key: "human",
  name: "双人评",
  desc: "双人双盲各一票",
  humanLoad: 100,
  humanRole: "常规 2 票 · 专家仲裁",
  quality: "最高",
  qualityDetail: "双盲 · 专家仲裁",
  output: "低",
  outputLevel: 1,
  fit: "黄金基线",
},
```

新增板头/板底键：

```ts
modesBoardMode: "模式",
modesBoardRoutine: "常规判定",
modesBoardHuman: "人工角色",
modesBoardQuality: "质量保障",
modesBoardOutput: "产量",
modesFootNote:
  "四种模式的分歧都进入人工盲仲裁；“人工 0”仅指常规判定没有人工票。AI 级联的未升级单票直接定稿，只有升级样本的两票分歧或抽检翻案才进入仲裁。",
```

- [ ] **Step 4: 重写 `ModeGrid.vue` 结构与桌面 CSS**

模板结构：

```vue
<div class="mode-board">
  <div class="mode-board-head" aria-hidden="true">
    <span>{{ t("page.landing.modesBoardMode") }}</span>
    <span>{{ t("page.landing.modesBoardRoutine") }}</span>
    <span>{{ t("page.landing.modesBoardHuman") }}</span>
    <span>{{ t("page.landing.modesBoardQuality") }}</span>
    <span>{{ t("page.landing.modesBoardOutput") }}</span>
  </div>

  <ul class="mode-list">
    <li v-for="(mode, index) in cards" :key="mode.key" class="mode-row">
      <div class="mode-identity">
        <span class="mode-icon"><LandingIcon :name="mode.icon" :size="20" /></span>
        <div class="mode-identity-body">
          <div class="mode-name-line">
            <h3 class="mode-name">{{ mode.name }}</h3>
            <span v-if="index === 0" class="mode-default">{{ t("page.landing.modesDefault") }}</span>
          </div>
          <p class="mode-desc">{{ mode.desc }} <span class="mode-fit">· {{ mode.fit }}</span></p>
        </div>
      </div>

      <div class="mode-routine">
        <span class="mode-label">{{ t("page.landing.modesBoardRoutine") }}</span>
        <div class="mode-split-track" aria-hidden="true">
          <span class="mode-split-ai" :style="{ width: `${mode.aiLoad}%` }" />
          <span class="mode-split-human" :style="{ width: `${mode.humanLoad}%` }" />
        </div>
        <span class="mode-routine-value">AI {{ mode.aiLoad }} / 人 {{ mode.humanLoad }}</span>
      </div>

      <div class="mode-human">
        <span class="mode-label">{{ t("page.landing.modesBoardHuman") }}</span>
        {{ mode.humanRole }}
      </div>

      <div class="mode-quality">
        <span class="mode-label">{{ t("page.landing.modesBoardQuality") }}</span>
        <span class="mode-quality-tag">{{ mode.quality }}</span>
        <span class="mode-quality-detail">{{ mode.qualityDetail }}</span>
      </div>

      <div class="mode-output">
        <span class="mode-label">{{ t("page.landing.modesBoardOutput") }}</span>
        <span class="mode-dots" aria-hidden="true">
          <span v-for="dot in 4" :key="dot" :class="{ 'is-on': dot <= mode.outputLevel }" />
        </span>
        <span class="mode-output-value">{{ mode.output }}</span>
      </div>
    </li>
  </ul>

  <p class="mode-board-foot">{{ t("page.landing.modesFootNote") }}</p>
</div>
```

桌面 CSS 要点：

- `.mode-board`：1px 边框、`background: var(--surface)`、`min-width: 0`。
- `.mode-board-head`：五列 grid，小号 mono 标签，`padding: 10px 16px`，底部分隔线。
- `.mode-list`：`margin: 0; padding: 0; list-style: none`。
- `.mode-row`：五列 grid `minmax(200px,1.5fr) minmax(140px,1fr) minmax(140px,1fr) minmax(180px,1.2fr) minmax(80px,.5fr)`，`gap: 16px`，`padding: 16px`，`border-top: 1px solid var(--line)`。
- `.mode-identity`：图标 + 文本，`display:flex; gap:10px; align-items:flex-start`。
- `.mode-name`：17px/600；`.mode-desc`：11px，`var(--text-muted)`；`.mode-fit`：`var(--text-faint)`。
- `.mode-split-track`：flex，高 6px，`background: var(--surface-hover)`；AI 用 accent，人工用 `var(--line-strong)`。
- `.mode-label`：桌面 `display:none`，`color: var(--text-faint)`，9px mono。
- `.mode-human`、`.mode-quality`、`.mode-output`：11px，`color: var(--text-muted)`；quality tag 用 accent 边框，detail 用 faint。
- `.mode-dots`：4 个 8px 方块，`.is-on` 用 accent。
- `.mode-board-foot`：`margin:0; padding: 12px 16px; border-top: 1px solid var(--line); color: var(--text-faint); font-size: 11px; line-height:1.7`。
- 删除旧的 `.mode-card`、`.mode-card-head`、`.mode-split-labels`、`.mode-fit` 旧布局等不再使用的选择器。

- [ ] **Step 5: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingModes.test.ts src/landing-content.test.ts src/landing-hierarchy.test.ts`

Expected: PASS。

- [ ] **Step 6: 全量测试、构建并提交**

Run: `cd packages/web && pnpm test && pnpm build`

Expected: 全部通过。

```bash
git add packages/web/src/locales/zh-CN.ts \
  packages/web/src/components/landing/ModeGrid.vue \
  packages/web/src/components/landing/landingModes.test.ts \
  packages/web/src/landing-content.test.ts \
  packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): compare HAI modes with arbitration"
```

---

### Task 3: 响应式、章节高度与视觉验证

**Files:**
- Modify: `packages/web/src/components/landing/ModeGrid.vue`（仅响应式 CSS）
- Verify: `packages/web/src/pages/LandingPage.vue`（03 section 高度）

**Interfaces:**
- Consumes: Task 2 的 `.mode-board` / `.mode-row` / `.mode-label`。
- Produces: `≥961px` 五列矩阵；`641–960px` 两列卡片；`≤640px` 单列。

- [ ] **Step 1: 加响应式 CSS**

在 `ModeGrid.vue` 的 `@media (max-width: 960px)` 中：

- 隐藏 `.mode-board-head`。
- `.mode-list` 改为 `display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--line)`。
- `.mode-row` 改为 `display:flex; flex-direction:column; gap:12px; padding:16px; border-top:0; background:var(--surface)`。
- 让 `.mode-label` 显示为块级小标签。
- `.mode-routine`、`.mode-quality`、`.mode-output` 用 flex 横向排列，允许换行。
- `.mode-board-foot` 保留。

在 `@media (max-width: 640px)` 中：

- `.mode-list` 改为单列。
- `.mode-row` 间距改为 14px。
- 板底说明允许换行。

- [ ] **Step 2: 全量测试与构建**

Run: `cd packages/web && pnpm test && pnpm build`

Expected: 全部通过。

- [ ] **Step 3: 浏览器几何检查**

启动 `pnpm dev --port 5199`，用 Chromium 在 1440×900、1024×900、960×900、375×812 检查：

- `document.documentElement.scrollWidth === innerWidth`。
- `#modes` 高度：1440 ≤720，1024 ≤700；记录实际值。
- 960 下 `.mode-list` 为两列；375 下为单列。
- 「升级分歧仲裁 · 故障降级」与板底说明完整可见，不裁切。
- `.mode-board-head` 在 960/375 隐藏，`.mode-label` 可见。
- 无新增按钮/focusable；`.mode-dots`、`.mode-split-track` 为 `aria-hidden`。

若 1440 下 `#modes` 仍 >720：先把 `.mode-row` padding 从 16px 降到 12px，再复测；不要改其他章节。

- [ ] **Step 4: Lighthouse 可访问性**

在应用内浏览器对 http://localhost:5199/ 跑 Lighthouse。

Expected: Accessibility / Best Practices / SEO = 1.0。若出现对比度问题，只调整 `ModeGrid.vue` 内文字颜色到现有 token，不新增颜色。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/components/landing/ModeGrid.vue
git commit -m "fix(web): compact HAI matrix on small screens"
```

---

## Self-Review

- **Spec coverage:** 02 查询集名称 → Task 1；03 仲裁口径、四维对比、高度 → Task 2/3。
- **Review Focus:** AI 级联/双评仲裁文本、常规条与人工角色分离、961–1024 与 375 长文本、aria-hidden → Task 2 测试 + Task 3 浏览器检查。
- **Type consistency:** `ModeStep` 字段在 Task 2 的 locale、组件、测试中同名；`aiLoad` 仍由 `100 - humanLoad` 计算。
- **Proportion:** 计划只固定接口、精确文案与关键断言；CSS 细节留给实现者。
