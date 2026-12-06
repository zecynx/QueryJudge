# Landing Page 视觉层级与图解优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按已确认的 B 方案改造 Landing Page：删除多余演示账号信息、拉开章节层级、加入统一线性图标、流程改管道图、HAI 改 2×2 分工卡片。

**Architecture:** 新增一个纯展示的内联 SVG 图标组件与一个独立的 `ModeGrid` 组件；`LandingPage.vue` 只负责板块编排和少量布局样式。图标是装饰性的，所有关键信息仍由可见文本承载。流程与 HAI 的分工条用 CSS 绘制，不引入图片或新依赖。

**Tech Stack:** Vue 3 `<script setup>`、TypeScript、vue-i18n、Vitest + happy-dom、scoped CSS、内联 SVG。

**Spec:** `docs/superpowers/specs/2026-12-06-landing-visual-hierarchy-design.md`

## Global Constraints

- 不新增运行时依赖；图标全部内联 SVG。
- 图标统一 24×24 viewBox、1.5px 描边、`stroke-linecap="square"`、`currentColor`。
- 图标容器统一 40×40、1px `var(--line)` 边框；图标本身 20px。
- 章节头只显示 `01–06`，不加“痛点 / 流程”等标签；删除流程与模式的全部内层编号。
- 除删除 `heroDemoNote` 外，不改现有 Landing 文案、板块顺序、CTA 逻辑。
- HAI 模式保持 4 个、顺序不变：`cascade / panel / humanLlm / human`，`humanLoad` 分别为 5 / 0 / 50 / 100。
- 所有图标 `aria-hidden="true"`；分工条本身 `aria-hidden`，比例用可见文本表达。
- 375 / 960 / 1440 无页面级横向溢出。
- 不新增动画；`prefers-reduced-motion` 行为不变。
- 保留 Landing 局部 token：`--text-faint: #8b8b94`、`--grade-0: #9aa3ae`。
- 测试命令统一在 `packages/web` 下执行；完整验证为 `pnpm test && pnpm build`。

## Review Focus

1. **375px 的 HAI 分工条与标签**：`AI 95%` / `人工 5%` 不得挤成不可读的竖排，卡片不得把页面撑出横向滚动。`landingModes.test.ts` 固定 95/5、100/0、50/50、0/100；视觉走查确认 375px。
2. **960px 的网格断点**：痛点必须单列，同时质控 / AI / HAI 保持双列；AI 第五张跨列卡不得破坏网格。视觉走查确认 960px。
3. **流程连接线对齐**：桌面端线段从图标右边到下一图标左边，最后一步不拖尾；移动端转为纵向。视觉走查确认三个宽度。
4. **自助部署页脚不受影响**：删除账号段落后，`FooterCta` 的 demo / login / setup / console 四态与失败提示必须原样工作。现有 `landingFooterCta.test.ts` 与 `landing-cta.test.ts` 覆盖。
5. **图标不得为空**：每个 `LANDING_ICON_NAMES` 名称必须渲染出至少一个 SVG 子元素；否则页面会出现空方块。`landingIcons.test.ts` 覆盖。
6. **章节层级**：页面必须恰好有 6 个章节编号，且源码中不再出现 `flow-num`、`mode-index`。`landing-hierarchy.test.ts` 覆盖。
7. **减弱动效**：本次不新增动画；HeroBoard 原有行为不变。视觉走查时模拟 `prefers-reduced-motion: reduce`。

---

### Task 1: 删除 Landing 演示账号信息

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/components/landing/FooterCta.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/landing-content.test.ts`
- Test: `packages/web/src/components/landing/landingFooterCta.test.ts`

**Interfaces:**
- Consumes: 现有 `heroDemoNote`、`footerDemoNote` 文案键。
- Produces: `heroDemoNote` 键删除；`footerDemoNote` 保留，仅用于页脚底部的重置提示。

- [ ] **Step 1: 写失败测试**

`landing-content.test.ts` 最后一个测试改为：

```ts
it("demo reset wording is consistent across banner and footer", () => {
  expect(landing.footerDemoNote).toContain("03:17 (UTC)");
  expect(messages.layout.demoBanner).toContain("03:17 (UTC)");
  expect(landing).not.toHaveProperty("heroDemoNote");
});
```

`landingFooterCta.test.ts` 第一个测试改为：

```ts
it("offers both demo roles without exposing credentials", () => {
  const el = mount("demo");

  expect(el.textContent).toContain("进入演示");
  expect(el.textContent).toContain("用演示账号直接进入，查看一轮完整评测。");
  expect(el.textContent).not.toContain("demo-rater");
  expect(el.textContent).not.toContain("demo2026");
  expect(el.textContent).toContain("以标注员身份体验");
  expect(el.textContent).toContain("以管理员身份体验");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/landing-content.test.ts src/components/landing/landingFooterCta.test.ts`

Expected: FAIL — `heroDemoNote` 仍存在，`FooterCta` 仍渲染 `demo-rater`。

- [ ] **Step 3: 删除渲染与文案键**

- `LandingPage.vue`：删除 Hero 内的 `<p v-if="isDemoInstance" class="hero-demo-note">…</p>`，删除 `.hero-demo-note` 样式块。
- `FooterCta.vue`：删除 `<p v-if="isDemo" class="footer-demo-note">…</p>`，删除 `.footer-demo-note` 样式块。
- `zh-CN.ts`：删除 `heroDemoNote` 键。
- 保留 `LandingPage.vue` 页脚底部的 `footerDemoNote` 重置提示；保留 `isDemoInstance` 的其他用途。

- [ ] **Step 4: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/landing-content.test.ts src/components/landing/landingFooterCta.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/components/landing/FooterCta.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-content.test.ts packages/web/src/components/landing/landingFooterCta.test.ts
git commit -m "fix(web): remove demo credentials from landing"
```

---

### Task 2: 新增 Landing 图标组件与图标集

**Files:**
- Create: `packages/web/src/components/landing/landing-icons.ts`
- Create: `packages/web/src/components/landing/LandingIcon.vue`
- Test: `packages/web/src/components/landing/landingIcons.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `export const LANDING_ICON_NAMES = [...] as const`
  - `export type LandingIconName = (typeof LANDING_ICON_NAMES)[number]`
  - `<LandingIcon :name="LandingIconName" :size="number = 20" />`，渲染 `aria-hidden` 的 24×24 SVG。

- [ ] **Step 1: 写失败测试**

`landingIcons.test.ts`：

```ts
import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import LandingIcon from "./LandingIcon.vue";
import { LANDING_ICON_NAMES, type LandingIconName } from "./landing-icons";

function mount(name: LandingIconName): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(LandingIcon as Component, { name });
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("landing icon set", () => {
  it("renders a decorative 24px svg with content for every icon", () => {
    for (const name of LANDING_ICON_NAMES) {
      const el = mount(name);
      const svg = el.querySelector("svg");
      expect(svg, name).not.toBeNull();
      expect(svg?.getAttribute("viewBox"), name).toBe("0 0 24 24");
      expect(svg?.getAttribute("aria-hidden"), name).toBe("true");
      expect(svg?.children.length, name).toBeGreaterThan(0);
    }
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingIcons.test.ts`

Expected: FAIL — 组件与图标文件不存在。

- [ ] **Step 3: 实现图标清单**

`landing-icons.ts` 导出这 18 个唯一名称，顺序固定：

```ts
export const LANDING_ICON_NAMES = [
  "chart-question",
  "clock-coin",
  "split-check",
  "plug",
  "layers",
  "gavel",
  "cascade",
  "twin-model",
  "handoff",
  "two-users",
  "gate-check",
  "star-pulse",
  "blind-eye",
  "sample-grid",
  "model-stack",
  "recycle",
  "api",
  "report",
] as const;
```

每个图标的语义：

| 名称 | 画面 |
|------|------|
| `chart-question` | 坐标轴 + 下行折线，末端留一个断开的方块 |
| `clock-coin` | 时钟圆盘 + 右下角一枚硬币 |
| `split-check` | 两个判定节点，一个对勾、一个缺口 |
| `plug` | 插头主体 + 两个插脚 + 一段线 |
| `layers` | 三层堆叠的薄板 |
| `gavel` | 法槌 + 底座横线 |
| `cascade` | 顶部宽条 + 向下分叉到两个小方块 |
| `twin-model` | 两个重叠的方形模型 + 两个对勾 |
| `handoff` | 左侧芯片方块 + 右侧人形 + 中间箭头 |
| `two-users` | 两个人形并排 |
| `gate-check` | 门/拱形 + 门内对勾 |
| `star-pulse` | 五角星 + 一条水平脉冲线 |
| `blind-eye` | 眼睛轮廓 + 斜杠 |
| `sample-grid` | 3×3 网格 + 一个实心格 |
| `model-stack` | 三个错位堆叠的芯片 |
| `recycle` | 两个首尾相接的循环箭头 |
| `api` | 一对尖括号 + 中间节点 |
| `report` | 文档轮廓 + 上升折线 |

- [ ] **Step 4: 实现 `LandingIcon.vue`**

要求：

```ts
withDefaults(defineProps<{ name: LandingIconName; size?: number }>(), { size: 20 });
```

模板用一个 `<svg>`，属性固定：

```
viewBox="0 0 24 24"
fill="none"
stroke="currentColor"
stroke-width="1.5"
stroke-linecap="square"
stroke-linejoin="miter"
aria-hidden="true"
focusable="false"
```

每个名称对应一个 `<template v-if="name === '…'">` 分支，分支内直接写 `path / circle / rect / line`。不使用 `v-html`。

- [ ] **Step 5: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingIcons.test.ts`

Expected: PASS，18 个名称均有非空 SVG。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/components/landing/landing-icons.ts packages/web/src/components/landing/LandingIcon.vue packages/web/src/components/landing/landingIcons.test.ts
git commit -m "feat(web): add landing icon set"
```

---

### Task 3: 章节编号降为 metadata

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`
- Test: `packages/web/src/landing-hierarchy.test.ts`（新建）

**Interfaces:**
- Consumes: 现有 6 处 `.section-index` 标记。
- Produces: 章节编号样式只保留 `01–06`，右侧 1px 竖线，颜色 `--text-faint`。

- [ ] **Step 1: 写失败测试**

`landing-hierarchy.test.ts`：

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");

describe("landing hierarchy", () => {
  it("marks six chapters with numbers only", () => {
    const indices = [...source.matchAll(/class="section-index"[^>]*>(\d{2})</g)].map(
      (match) => match[1],
    );
    expect(indices).toEqual(["01", "02", "03", "04", "05", "06"]);
  });

  it("demotes chapter numbers below section titles", () => {
    expect(source).toMatch(/\.section-index\s*\{[^}]*color:\s*var\(--text-faint\)/s);
    expect(source).toMatch(/\.section-index\s*\{[^}]*border-right:\s*1px solid var\(--line\)/s);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts`

Expected: FAIL — `.section-index` 仍是 `var(--accent)`，没有 `border-right`。

- [ ] **Step 3: 调整样式**

把 `.section-index` 改为：

```css
.section-index {
  display: inline-block;
  box-sizing: border-box;
  height: 20px;
  margin-top: 6px;
  padding-right: 16px;
  border-right: 1px solid var(--line);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  line-height: 20px;
}
```

在 `@media (max-width: 640px)` 内补：

```css
.section-index {
  height: 18px;
  margin-top: 4px;
  padding-right: 12px;
  line-height: 18px;
}
```

- [ ] **Step 4: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/landing-hierarchy.test.ts
git commit -m "refactor(web): demote landing chapter numbers"
```

---

### Task 4: 流程改为管道图

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`
- Test: `packages/web/src/landing-hierarchy.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `LandingIcon` 与 `LandingIconName`。
- Produces: 流程三步使用 `feature-icon`，无 `.flow-num`；桌面横向连接线、≤960px 纵向连接线。

- [ ] **Step 1: 写失败测试**

在 `landing-hierarchy.test.ts` 追加：

```ts
it("replaces flow step numbers with an icon pipeline", () => {
  expect(source).not.toContain('class="flow-num"');
  expect(source).toContain("LandingIcon");
  expect(source).toContain("flowIcons");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts`

Expected: FAIL — 仍存在 `flow-num`，没有 `LandingIcon` / `flowIcons`。

- [ ] **Step 3: 替换流程标记**

在 `LandingPage.vue` 的 `<script setup>` 中：

```ts
import LandingIcon from "../components/landing/LandingIcon.vue";

const flowIcons = ["plug", "layers", "gavel"] as const;
```

把流程项中的 `<span class="flow-num">{{ pad(index + 1) }}</span>` 换成：

```html
<span class="feature-icon">
  <LandingIcon :name="flowIcons[index]" />
</span>
```

`pad()` 暂时保留——HAI 模式还在用它，Task 5 再删。

- [ ] **Step 4: 加入图标容器与管道样式**

在 `.flow` 前加入通用容器：

```css
.feature-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-muted);
}
```

把 `.flow` / `.flow-step` 改为：

```css
.flow {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 32px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.flow-step {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.flow-step:not(:last-child)::after {
  position: absolute;
  top: 20px;
  left: 40px;
  width: calc(100% - 8px);
  height: 1px;
  background: var(--line-strong);
  content: "";
}

.flow .feature-icon {
  position: relative;
  z-index: 1;
  background: var(--bg);
}
```

删除 `.flow-num` 样式与 `.flow-step` 原来的 `padding-top` / `border-top`。

在 `@media (max-width: 960px)` 内改为：

```css
.flow {
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
}

.flow-step {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  column-gap: 16px;
  padding: 18px 0;
  border-top: 1px solid var(--line);
}

.flow-step:first-child {
  border-top-color: var(--line-strong);
}

.flow-step:not(:last-child)::after {
  top: 58px;
  left: 20px;
  width: 1px;
  height: calc(100% - 40px);
}

.flow-step > div {
  min-width: 0;
}
```

- [ ] **Step 5: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): render landing flow as a pipeline"
```

---

### Task 5: HAI 协同评测改为 2×2 分工卡片

**Files:**
- Create: `packages/web/src/components/landing/ModeGrid.vue`
- Test: `packages/web/src/components/landing/landingModes.test.ts`
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-hierarchy.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `LandingIcon`；`page.landing.modes`、`modesDefault`、`modesFit`、`modesHumanLoad`。
- Produces: `<ModeGrid />`，无 props；渲染 4 张 `.mode-card`，每张含 `.mode-split-ai` / `.mode-split-human`，宽度分别为 95/5、100/0、50/50、0/100。

- [ ] **Step 1: 写失败测试**

`landingModes.test.ts`：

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

describe("HAI mode grid", () => {
  it("renders four cards with icons, splits, and a single default badge", () => {
    const el = mount();
    const cards = [...el.querySelectorAll<HTMLElement>(".mode-card")];

    expect(cards).toHaveLength(4);
    expect(el.querySelector(".mode-grid")).not.toBeNull();
    expect(el.querySelectorAll(".mode-default")).toHaveLength(1);
    expect(el.querySelector(".mode-index")).toBeNull();

    for (const card of cards) {
      expect(card.querySelector("svg")).not.toBeNull();
      expect(card.querySelector(".mode-split-track")).not.toBeNull();
      expect(card.textContent).toContain("适用");
    }
  });

  it("shows each mode's AI/human split", () => {
    const el = mount();
    const shares = [...el.querySelectorAll<HTMLElement>(".mode-card")].map((card) => ({
      ai: card.querySelector<HTMLElement>(".mode-split-ai")?.style.width,
      human: card.querySelector<HTMLElement>(".mode-split-human")?.style.width,
    }));

    expect(shares).toEqual([
      { ai: "95%", human: "5%" },
      { ai: "100%", human: "0%" },
      { ai: "50%", human: "50%" },
      { ai: "0%", human: "100%" },
    ]);
  });
});
```

在 `landing-hierarchy.test.ts` 追加：

```ts
it("replaces the mode ladder with the 2x2 ModeGrid", () => {
  expect(source).not.toContain("mode-index");
  expect(source).toContain("<ModeGrid");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingModes.test.ts src/landing-hierarchy.test.ts`

Expected: FAIL — `ModeGrid.vue` 不存在；`LandingPage.vue` 仍有 `mode-index`。

- [ ] **Step 3: 增加文案键**

在 `zh-CN.ts` 的 `landing` 段、`modesFit` 后加：

```ts
modesAiShare: "AI",
modesHumanShare: "人工",
```

- [ ] **Step 4: 实现 `ModeGrid.vue`**

脚本：

```ts
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import LandingIcon from "./LandingIcon.vue";
import type { LandingIconName } from "./landing-icons";

interface ModeStep {
  key: string;
  name: string;
  desc: string;
  humanLoad: number;
  fit: string;
}

const MODE_ICONS: Record<string, LandingIconName> = {
  cascade: "cascade",
  panel: "twin-model",
  humanLlm: "handoff",
  human: "two-users",
};

const { t, tm } = useI18n();
const cards = computed(() =>
  (tm("page.landing.modes") as ModeStep[]).map((mode) => ({
    ...mode,
    aiLoad: 100 - mode.humanLoad,
    icon: MODE_ICONS[mode.key] ?? "cascade",
  })),
);
```

模板结构：

```html
<ul class="mode-grid">
  <li
    v-for="(mode, index) in cards"
    :key="mode.key"
    class="mode-card"
    :class="{ 'mode-card--default': index === 0 }"
  >
    <div class="mode-card-head">
      <span class="mode-icon"><LandingIcon :name="mode.icon" /></span>
      <div class="mode-name-line">
        <span class="mode-name">{{ mode.name }}</span>
        <span v-if="index === 0" class="mode-default">
          {{ t("page.landing.modesDefault") }}
        </span>
      </div>
    </div>
    <p class="mode-desc">{{ mode.desc }}</p>
    <div class="mode-split">
      <div class="mode-split-labels">
        <span>{{ t("page.landing.modesAiShare") }} {{ mode.aiLoad }}%</span>
        <span>{{ t("page.landing.modesHumanShare") }} {{ mode.humanLoad }}%</span>
      </div>
      <div class="mode-split-track" aria-hidden="true">
        <span class="mode-split-ai" :style="{ width: `${mode.aiLoad}%` }" />
        <span class="mode-split-human" :style="{ width: `${mode.humanLoad}%` }" />
      </div>
    </div>
    <div class="mode-fit">
      <span class="mode-fit-label">{{ t("page.landing.modesFit") }}</span>
      <span>{{ mode.fit }}</span>
    </div>
  </li>
</ul>
```

样式要求：

- `.mode-grid`：2 列，`gap: 1px`，`padding: 1px`，`background: var(--line)`，`border: 1px solid var(--line)`。
- `.mode-card`：`background: var(--surface)`，`padding: 20px`，`display: flex; flex-direction: column`。
- `.mode-card--default`：`background: var(--surface-raised)`，`box-shadow: inset 0 2px 0 var(--accent)`。
- `.mode-icon`：40×40，1px `var(--line)`，图标 20px；默认卡边框与图标色改 `var(--accent)`。
- `.mode-split-track`：`display: flex; height: 6px; background: var(--surface-hover)`。
- `.mode-split-ai`：`background: var(--accent)`；`.mode-split-human`：`background: var(--line-strong)`。
- `.mode-split-labels`：`display: flex; justify-content: space-between; gap: 8px`，mono 11px，`--text-faint`。
- `.mode-fit`：`margin-top: 14px`，12px，`--text-muted`。
- `@media (max-width: 640px)`：`.mode-grid` 单列；`.mode-card` padding 16px。

- [ ] **Step 5: 替换 LandingPage 中的模式列表**

- 引入 `ModeGrid`。
- 删除 `ModeStep` 接口与 `modes` computed。
- 用 `<ModeGrid />` 替换整个 `<ol class="mode-ladder">…</ol>`。
- 删除 `.mode-ladder` 到 `.mode-fit-label` 的整段样式（保留 `.modes-block`、`.subsection-head`、`.subsection-title`）。
- 删除已无引用的 `pad()` 函数。

- [ ] **Step 6: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingModes.test.ts src/landing-hierarchy.test.ts`

Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add packages/web/src/components/landing/ModeGrid.vue packages/web/src/components/landing/landingModes.test.ts packages/web/src/pages/LandingPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): rebuild HAI modes as 2x2 cards"
```

---

### Task 6: 痛点 / 质控 / AI 支持加图标

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`
- Test: `packages/web/src/landing-hierarchy.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `LandingIcon`、Task 4 的 `.feature-icon` 容器。
- Produces: 痛点 3 张、质控 4 张、AI 5 张卡片均含图标；AI 第五张 `.pillar--wide` 跨两列。

- [ ] **Step 1: 写失败测试**

在 `landing-hierarchy.test.ts` 追加：

```ts
it("gives every pillar an icon and widens the coming-soon AI card", () => {
  expect(source).toContain("const painIcons");
  expect(source).toContain("const qcIcons");
  expect(source).toContain("const aiIcons");
  expect(source).toContain("'pillar--wide': item.comingSoon");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts`

Expected: FAIL — 三个图标数组尚不存在。

- [ ] **Step 3: 加图标数组与标记**

脚本中加：

```ts
const painIcons = ["chart-question", "clock-coin", "split-check"] as const;
const qcIcons = ["gate-check", "star-pulse", "blind-eye", "sample-grid"] as const;
const aiIcons = ["cascade", "model-stack", "recycle", "api", "report"] as const;
```

痛点卡片改为：

```html
<li v-for="(pain, index) in pains" :key="pain.title" class="pillar">
  <span class="feature-icon"><LandingIcon :name="painIcons[index]" /></span>
  <div class="pillar-body">
    <h3 class="pillar-title">{{ pain.title }}</h3>
    <p class="pillar-desc">{{ pain.desc }}</p>
  </div>
</li>
```

质控卡片同样处理：`v-for="item in qc"` 改为 `v-for="(item, index) in qc"`，加 `qcIcons[index]` 与 `.pillar-body`，结构同痛点。

AI 卡片改为：

```html
<li
  v-for="(item, index) in ai"
  :key="item.title"
  class="pillar"
  :class="{ 'pillar--wide': item.comingSoon }"
>
  <span class="feature-icon"><LandingIcon :name="aiIcons[index]" /></span>
  <div class="pillar-body">
    <div class="pillar-title-line">
      <h3 class="pillar-title">{{ item.title }}</h3>
      <span v-if="item.comingSoon" class="pillar-badge">
        {{ t("page.landing.aiComingSoon") }}
      </span>
    </div>
    <p class="pillar-desc">{{ item.desc }}</p>
  </div>
</li>
```

- [ ] **Step 4: 样式与断点**

在 `.pillar` 附近加：

```css
.pillar > .feature-icon {
  margin-bottom: 14px;
}

.pillar-body {
  min-width: 0;
}

.pillar--wide {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.pillar--wide > .feature-icon {
  margin-bottom: 0;
}
```

断点调整：

- `@media (max-width: 960px)` 中，把原来的 `.pillar-grid { grid-template-columns: minmax(0, 1fr); }` 改为只作用于痛点：

```css
.pillar-grid--pains {
  grid-template-columns: minmax(0, 1fr);
}
```

- 在 `@media (max-width: 640px)` 中加：

```css
.pillar-grid {
  grid-template-columns: minmax(0, 1fr);
}

.pillar--wide {
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
}

.pillar--wide > .feature-icon {
  margin-bottom: 14px;
}
```

这样质控与 AI 在 641–960px 保持双列，痛点在该区间单列。

- [ ] **Step 5: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): add icons to landing pillars"
```

---

### Task 7: 视觉走查与响应式收尾

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`（按走查结果微调）
- Modify: `packages/web/src/components/landing/ModeGrid.vue`（按走查结果微调）
- Modify: `packages/web/src/components/landing/LandingIcon.vue`（按走查结果微调）
- Test: 全量测试 + 截图 + Lighthouse

**Interfaces:**
- Consumes: Tasks 1–6 的全部产出。
- Produces: 375 / 960 / 1440 三档视觉通过；无横向溢出；Lighthouse 三项 1.0。

- [ ] **Step 1: 启动本地预览**

Run: `cd packages/web && pnpm dev --port 5199`

- [ ] **Step 2: 截取并检查三档宽度**

用 Chrome headless 或应用内浏览器截取 375 / 960 / 1440 三档。Chrome headless 示例：

```bash
mkdir -p /tmp/landing-shots
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars --window-size=375,5600 --virtual-time-budget=2500 --screenshot=/tmp/landing-shots/375.png http://localhost:5199/
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars --window-size=960,5400 --virtual-time-budget=2500 --screenshot=/tmp/landing-shots/960.png http://localhost:5199/
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars --window-size=1440,5200 --virtual-time-budget=2500 --screenshot=/tmp/landing-shots/1440.png http://localhost:5199/
```

逐项检查：

- 章节头只有 `01–06`，灰色、小号，右侧竖线不与 H2 竞争。
- 痛点、流程、质控、AI 的图标都存在、对齐、大小一致。
- 流程：桌面线段从图标右边接到下一图标左边，第三步后无拖尾；移动端为纵向线。
- HAI：桌面 2×2；每张卡的分工条比例正确；默认卡有 accent 顶线；375px 单列可读。
- 质控 / AI：960px 保持双列；AI 第五张跨列；640px 以下单列。
- Hero 与页脚不再出现演示账号；页脚仍有每日重置提示。
- 页面 `document.documentElement.scrollWidth === window.innerWidth`。

- [ ] **Step 3: 减弱动效检查**

模拟 `prefers-reduced-motion: reduce`：HeroBoard 行入场动画应为 `none`，内容不透明；本次新增元素无动画。

- [ ] **Step 4: Lighthouse**

对 `http://localhost:5199/` 跑 Lighthouse，确认 Accessibility / Best Practices / SEO 均为 1.0。若出现对比度或结构问题，修正后重跑。

- [ ] **Step 5: 全量验证**

Run: `cd packages/web && pnpm test && pnpm build`

Expected: 全部测试通过，构建通过（仅有既存 chunk 体积警告）。

- [ ] **Step 6: 提交走查修正（如有）**

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/components/landing/ModeGrid.vue packages/web/src/components/landing/LandingIcon.vue
git commit -m "fix(web): polish landing visual hierarchy"
```
