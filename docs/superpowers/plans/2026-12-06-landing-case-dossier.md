# Landing 评测档案化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Landing Page 从“图标 + 短文”的线框式说明改造成一次耳机类目评测的档案：七个编号章节、每章一张产品图解、去掉多余线条，同时保留 HAI 与结果板的既有视觉。

**Architecture:** 新增 5 个无 props 的 landing 展示组件，各自从 `page.landing` 取文案；`LandingPage.vue` 只负责章节、编号、案例带与全宽背景带。所有图解用 HTML/CSS 与现有 `LandingIcon` 绘制，不引入图片或新依赖。

**Tech Stack:** Vue 3 `<script setup>`、vue-i18n、Vitest + happy-dom、scoped CSS、现有 landing tokens。

**Spec:** `docs/superpowers/specs/2026-12-06-landing-case-dossier-design.md`

**Execution:** Native（已选），在当前 `main` 上执行。

## Global Constraints

- 七个章节编号必须是 `01–07`；HAI 为 `03`，结果为 `04`，质控 `05`，AI `06`，部署 `07`。
- 桌面端（≥1025px）每个 `.section` 至少 `80vh`；≤960px 不强制，改为内容高度。
- 案例固定为 `耳机类目排序改版 · 第 2 轮`；查询集固定为 `无线降噪耳机` / `入耳式降噪耳机` / `适合小耳道的无线耳机`。
- Hero/结果板/流程运行台必须共用同一组查询；不得再出现 `52 寸白色风扇`、`iPhone Duo` 或 `儿童保温杯`。
- 部署文案保留 `PostgreSQL`，不加 `Coming soon` 或任何“实现中”标注。
- 不引入新运行时依赖、图片、插画库、图标库、圆角、渐变或阴影。
- 不新增滚动动画；`prefers-reduced-motion` 行为不变。
- 所有装饰性图解 `aria-hidden="true"`，且不包含可交互控件；可见文案必须能独立表达信息。
- 375 / 960 / 1440 三档不得出现页面级横向溢出。
- 验证命令统一在 `packages/web` 下：`pnpm test`、`pnpm build`。

## Review Focus

1. **375px 的长查询文本**：`适合小耳道的无线耳机` 在结果表与运行台芯片中不得把页面撑宽；应换行或内部滚动，不能裁掉关键字。
2. **960px 断点**：质控图注为 2×2、AI 与部署分栏改为上下、痛点与流程单列、HAI 仍 2×2；连接线不得错位。
3. **全宽背景带**：`01/03/05/07` 的背景带必须铺满视口但不产生横向滚动，也不能破坏 sticky nav。
4. **可访问性**：图解 aria-hidden、图注承载等价信息、静态“开始本轮”不能是 button、`--text-faint` 对比度保持。
5. **案例一致性**：Hero、结果表、运行台使用同一组耳机查询；不得残留风扇/iPhone/保温杯；部署仍显示 PostgreSQL。

---

### Task 1: 扩展部署图标并清理旧文案

**Files:**
- Modify: `packages/web/src/components/landing/landing-icons.ts`
- Modify: `packages/web/src/components/landing/LandingIcon.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-content.test.ts`
- Test: `packages/web/src/components/landing/landingIcons.test.ts`（现有，不改）

**Interfaces:**
- Produces: `LandingIconName` 增加 `"server" | "cloud" | "database"`；`LandingIcon.vue` 为这三个名字渲染至少一个 SVG 子元素。
- Produces: 删除未使用的 `page.landing.modesHumanLoad`；不改变其他 landing 文案。

- [ ] **Step 1: 先把三个名称加入图标清单**

在 `landing-icons.ts` 的 `LANDING_ICON_NAMES` 末尾加入 `"server"`、`"cloud"`、`"database"`。

- [ ] **Step 2: 运行图标测试确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingIcons.test.ts`
Expected: FAIL — 三个新名称的 `svg.children.length` 为 0。

- [ ] **Step 3: 为三个名称补 SVG 分支**

在 `LandingIcon.vue` 增加三个 `v-else-if` 分支，统一 24×24、1.5px 描边：
- `server`：两个 14×5 的堆叠矩形，右侧各两个小点。
- `cloud`：一个云朵轮廓路径，下方一条短横线。
- `database`：顶部椭圆 + 两条侧边 + 两条内部弧线，形成圆柱。

- [ ] **Step 4: 运行图标测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingIcons.test.ts`
Expected: PASS（1 file / 1 test）。

- [ ] **Step 5: 删除无用 locale 键并修正测试措辞**

- 从 `zh-CN.ts` 的 `page.landing` 删除 `modesHumanLoad: "人力投入",`。
- 把 `landing-content.test.ts` 中 `"mode ladder has four rows in AI-first order"` 改名为 `"mode grid has four modes in AI-first order"`，注释里的 `ladder` 改为 `grid`。

Run: `cd packages/web && pnpm vitest run src/components/landing/landingIcons.test.ts src/landing-content.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/components/landing/landing-icons.ts packages/web/src/components/landing/LandingIcon.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-content.test.ts
git commit -m "feat(web): add deploy icons and clean landing copy"
```

---

### Task 2: 把示例案例切换为耳机类目

**Files:**
- Modify: `packages/web/src/components/landing/HeroBoard.vue`
- Modify: `packages/web/src/components/landing/ResultsShowcase.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Test: `packages/web/src/components/landing/landingVisuals.test.ts`

**Interfaces:**
- Produces: Hero 查询 `无线降噪耳机`，属性芯片 `无线 / 降噪 / 蓝牙`，四行结果判定 `3 / 2 / 1 / 0`。
- Produces: 结果表三行查询 `无线降噪耳机` / `入耳式降噪耳机` / `适合小耳道的无线耳机`，指标数字与涨跌不变。

- [ ] **Step 1: 先改测试断言**

`landingVisuals.test.ts`：

```ts
it("hero board walks one query through AI grading and human review", () => {
  const el = mount(HeroBoard as Component);

  expect(el.textContent).toContain("无线降噪耳机");
  expect(el.textContent).toContain("头戴式无线降噪耳机");
  expect(el.textContent).toContain("入耳式无线降噪耳机");
  expect(el.textContent).toContain("耳机替换耳罩");
  const grades = [...el.querySelectorAll<HTMLElement>(".hb-grade")].map((badge) =>
    badge.textContent?.trim(),
  );
  expect(grades).toEqual(["3", "2", "1", "0"]);
  expect(el.textContent).toContain("人工复核");
  expect(el.textContent).toContain("NDCG@10");
  expect(el.textContent).toContain("示例数据");
});

it("results showcase compares two rounds per keyword", () => {
  const el = mount(ResultsShowcase as Component);

  expect(el.textContent).toContain("NDCG@10");
  expect(el.textContent).toContain("Precision@10");
  expect(el.textContent).toContain("MRR");
  expect(el.textContent).toContain("第 1 轮");
  expect(el.textContent).toContain("第 2 轮");
  for (const query of ["无线降噪耳机", "入耳式降噪耳机", "适合小耳道的无线耳机"]) {
    expect(el.textContent).toContain(query);
  }
  expect(el.textContent).toContain("+7.5%");
  expect(el.textContent).toContain("示例数据");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingVisuals.test.ts`
Expected: FAIL — 仍显示 `52 寸白色风扇` / `儿童保温杯`。

- [ ] **Step 3: 更新示例数据**

`zh-CN.ts`：`heroBoard.query` 改为 `"无线降噪耳机"`。

`HeroBoard.vue`：

```ts
const results = [
  { rank: "01", product: "头戴式无线降噪耳机 · 黑色", grade: 3, review: false },
  { rank: "02", product: "入耳式无线降噪耳机 · 白色", grade: 2, review: true },
  { rank: "03", product: "有线降噪耳机 · 3.5mm", grade: 1, review: false },
  { rank: "04", product: "耳机替换耳罩 · 通用", grade: 0, review: false },
] as const;
```

把 `.hb-attrs` 的三个芯片改为 `无线`、`降噪`、`蓝牙`。

`ResultsShowcase.vue`：第一行 `query` 保持 `无线降噪耳机`；第二行改为 `入耳式降噪耳机`；第三行改为 `适合小耳道的无线耳机`。`ndcg / precision / mrr / delta / trend` 全部不变。

- [ ] **Step 4: 运行确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingVisuals.test.ts`
Expected: PASS（3 tests）。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/components/landing/HeroBoard.vue packages/web/src/components/landing/ResultsShowcase.vue packages/web/src/locales/zh-CN.ts packages/web/src/components/landing/landingVisuals.test.ts
git commit -m "fix(web): use headphone evaluation case"
```

---

### Task 3: 七个章节、案例带与全宽背景带

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-hierarchy.test.ts`
- Modify: `packages/web/src/landing-content.test.ts`

**Interfaces:**
- Produces: 七个顶级 section，顺序为 `pains / how / modes / results / qc / ai / deploy`，编号 `01–07`。
- Produces: `#modes` 是独立 section；`03`；`#results` 为 `04`。
- Produces: `.case-strip` 位于 Hero 之后、`01` 之前；locale 键 `caseLabel`、`caseTitle`、`caseNote`。

- [ ] **Step 1: 先改结构测试**

`landing-hierarchy.test.ts` 改为：

```ts
it("marks seven chapters with numbers only", () => {
  const indices = [...source.matchAll(/class="section-index"[^>]*>(\d{2})</g)].map(
    (match) => match[1],
  );
  expect(indices).toEqual(["01", "02", "03", "04", "05", "06", "07"]);
});

it("keeps chapter numbers as muted metadata without a rule", () => {
  expect(source).toMatch(/\.section-index\s*\{[^}]*color:\s*var\(--text-faint\)/s);
  expect(source).not.toMatch(/\.section-index\s*\{[^}]*border-right/s);
});

it("promotes HAI to its own chapter and renumbers results", () => {
  expect(source).toMatch(/id="modes"[^>]*section--band/);
  expect(source).toMatch(/id="results"[\s\S]*?section-index[^>]*>04</);
  expect(source).toContain('class="case-strip"');
});
```

`landing-content.test.ts` 新增：

```ts
it("frames the page as one sample headphone case", () => {
  expect(landing.caseLabel).toBe("示例案例");
  expect(landing.caseTitle).toContain("耳机类目排序改版");
  expect(landing.caseNote).toContain("同一组查询");
});
```

保留现有的 `ModeGrid` 结构测试；旧的 pillar / flow 测试分别在 Task 4 与 Task 5 删除。

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts src/landing-content.test.ts`
Expected: FAIL — 仍为六个编号，HAI 仍在 `#how` 内。

- [ ] **Step 3: 调整模板结构**

`LandingPage.vue` 的 `<main>` 顺序改为：

```html
<section class="hero">...</section>

<p class="case-strip">
  <span class="case-strip-label">{{ t("page.landing.caseLabel") }}</span>
  <span class="case-strip-title">{{ t("page.landing.caseTitle") }}</span>
  <span class="case-strip-note">{{ t("page.landing.caseNote") }}</span>
</p>

<section id="pains" class="section section--band">...01...</section>
<section id="how" class="section">...02...</section>
<section id="modes" class="section section--band">...03 + ModeGrid...</section>
<section id="results" class="section">...04...</section>
<section id="qc" class="section section--band">...05...</section>
<section id="ai" class="section">...06...</section>
<section id="deploy" class="section section--band">...07...</section>
```

具体改动：
- 把原 `#how` 内的 `<section id="modes" class="modes-block">` 整块移出，成为顶级 `<section id="modes" class="section section--band">`；用统一 `section-head` 渲染 `03`、`modesTitle`、`modesNote`，下面只放 `<ModeGrid />`。
- 结果编号从 `03` 改为 `04`；质控 `04 → 05`；AI `05 → 06`；部署 `06 → 07`。
- 给 `#pains`、`#qc`、`#deploy` 加 `section--band`。
- 删除原 `#how` 里的 `modes-block` 包装和 `subsection-head` 标记。
- 删除 `.section { border-top: 1px solid var(--line); }`。

- [ ] **Step 4: 加 locale 键与全局样式**

`zh-CN.ts` 在 `page.landing` 增加：

```ts
caseLabel: "示例案例",
caseTitle: "耳机类目排序改版 · 第 2 轮",
caseNote: "以下用同一组查询，展开一次评测的完整链路。",
```

`LandingPage.vue` 样式：
- `.section`：桌面 `display:flex; flex-direction:column; justify-content:center; min-height:80vh; padding:96px 0;`；`@media (max-width:960px)` 改为 `min-height:auto; padding:64px 0;`；`@media (max-width:640px)` 为 `48px 0`。
- `.section--band`：`background:var(--surface); box-shadow:0 0 0 100vmax var(--surface); clip-path:inset(0 -100vmax);`（用 `clip-path` 避免横向滚动）。
- `.section-index`：删除 `padding-right` 与 `border-right`；保留 11px mono、`--text-faint`、`line-height:20px`。
- `.section-title`：`clamp(28px, 3vw, 36px)`；`.section-note` 14px。
- `.section-head`：`gap:20px; margin-bottom:40px;`。
- `.case-strip`：无边框、flex wrap、mono 11px、`gap:8px 16px`、`color:var(--text-faint)`；`.case-strip-label` 用 `--accent`，`.case-strip-title` 用 `--text`，`.case-strip-note` 用 `--text-muted`。
- 删除 `.modes-block`、`.subsection-head`、`.subsection-title` 样式。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts src/landing-content.test.ts`
Expected: PASS。

- [ ] **Step 6: 全量测试并提交**

Run: `cd packages/web && pnpm test`
Expected: 全部通过。

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-hierarchy.test.ts packages/web/src/landing-content.test.ts
git commit -m "feat(web): restructure landing into seven chapters"
```

---

### Task 4: 痛点三联图

**Files:**
- Create: `packages/web/src/components/landing/PainsTriptych.vue`
- Create: `packages/web/src/components/landing/landingPains.test.ts`
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-hierarchy.test.ts`

**Interfaces:**
- Consumes: `LandingIcon`、`page.landing.pains`、新增图注键。
- Produces: `<PainsTriptych />`，渲染 3 个 `.pain-panel`，每个含 `aria-hidden` 的 `.pain-visual`、`.pain-title`、`.pain-desc`。

- [ ] **Step 1: 写失败测试**

`landingPains.test.ts`：

```ts
import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import PainsTriptych from "./PainsTriptych.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(PainsTriptych as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("pains triptych", () => {
  it("renders three diagram panels with their copy", () => {
    const el = mount();
    const panels = [...el.querySelectorAll<HTMLElement>(".pain-panel")];

    expect(panels).toHaveLength(3);
    for (const panel of panels) {
      const visual = panel.querySelector<HTMLElement>(".pain-visual");
      expect(visual).not.toBeNull();
      expect(visual?.getAttribute("aria-hidden")).toBe("true");
      expect(visual?.children.length).toBeGreaterThan(0);
      expect(panel.querySelector(".pain-title")?.textContent).toBeTruthy();
      expect(panel.querySelector(".pain-desc")?.textContent).toBeTruthy();
    }
    expect(el.textContent).toContain("改版前");
    expect(el.textContent).toContain("数周");
    expect(el.textContent).toContain("脚本 A");
  });
});
```

在 `landing-hierarchy.test.ts`：
- 删除旧的 `it("gives every pillar an icon and widens the coming-soon AI card", ...)` 整段；它断言的 `painIcons / qcIcons / aiIcons / pillar--wide` 会被后续组件替换。
- 新增：

```ts
it("renders the pains triptych", () => {
  expect(source).toContain("<PainsTriptych");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingPains.test.ts src/landing-hierarchy.test.ts`
Expected: FAIL — 组件不存在 / LandingPage 未引用。

- [ ] **Step 3: 实现组件**

`PainsTriptych.vue`：
- `const { tm } = useI18n();`
- `const pains = computed(() => tm("page.landing.pains") as Array<{ title: string; desc: string }>);`
- `const icons = ["chart-question", "clock-coin", "split-check"] as const;`
- 模板：`.pains-triptych` > 3 个 `<article class="pain-panel">`。
- 每个 panel 的 `.pain-visual`：
  - 第 1 个：`.pv-compare`，两行 `.pv-result`（`改版前` / `改版后`），一个 `.pv-delta` 显示 `?`。
  - 第 2 个：`.pv-queue`，四行 `.pv-queue-row`，一个 `.pv-weeks` 显示 `数周`，一个 `.pv-meter`。
  - 第 3 个：`.pv-scripts`，三个 `.pv-script`，分别显示 `脚本 A / 2`、`脚本 B / 1`、`脚本 C / 3`，中间 `.pv-neq` 显示 `≠`。
- 文案区：`.pain-icon`（20px 图标，无边框）、`.pain-title`、`.pain-desc`。
- CSS：三列 `grid`，`gap:24px`；`.pain-visual` 高 200px、`background:var(--bg)`、无边框、`padding:16px`；`@media (max-width:960px)` 单列。

`zh-CN.ts` 新增：
```ts
painsVisualBefore: "改版前",
painsVisualAfter: "改版后",
painsVisualWeeks: "数周",
painsScriptA: "脚本 A",
painsScriptB: "脚本 B",
painsScriptC: "脚本 C",
```

- [ ] **Step 4: 接入 LandingPage**

- 导入 `PainsTriptych`。
- 把 `01` section 内的 `<ul class="pillar-grid pillar-grid--pains">` 整块替换为 `<PainsTriptych />`。
- 删除 `pains` computed 与 `painIcons`。
- 删除 `.pillar-grid--pains` 样式。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingPains.test.ts src/landing-hierarchy.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/components/landing/PainsTriptych.vue packages/web/src/components/landing/landingPains.test.ts packages/web/src/pages/LandingPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): add pains triptych"
```

---

### Task 5: 三步运行台

**Files:**
- Create: `packages/web/src/components/landing/FlowConsole.vue`
- Create: `packages/web/src/components/landing/landingFlow.test.ts`
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-hierarchy.test.ts`

**Interfaces:**
- Consumes: `LandingIcon`、`page.landing.flow`、`caseQueryHead/Attribute/LongTail`、新增运行台状态键。
- Produces: `<FlowConsole />`，渲染 3 个 `.console-step`，每个含 `aria-hidden` 的 `.console-panel`、`.console-chrome`、`.console-title`、`.console-desc`。

- [ ] **Step 1: 写失败测试**

`landingFlow.test.ts`：

```ts
import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import FlowConsole from "./FlowConsole.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(FlowConsole as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("flow console", () => {
  it("renders three sample screens and their steps", () => {
    const el = mount();
    const steps = [...el.querySelectorAll<HTMLElement>(".console-step")];

    expect(steps).toHaveLength(3);
    for (const step of steps) {
      const panel = step.querySelector<HTMLElement>(".console-panel");
      expect(panel).not.toBeNull();
      expect(panel?.getAttribute("aria-hidden")).toBe("true");
      expect(step.querySelector(".console-chrome")).not.toBeNull();
      expect(step.querySelector(".console-title")?.textContent).toBeTruthy();
      expect(step.querySelector(".console-desc")?.textContent).toBeTruthy();
    }
    expect(el.textContent).toContain("REST");
    expect(el.textContent).toContain("Elasticsearch");
    expect(el.textContent).toContain("Solr");
    expect(el.textContent).toContain("固定查询集");
    expect(el.textContent).toContain("校准门禁");
    expect(el.textContent).toContain("转人工");
    expect(el.textContent).toContain("抽检");
    expect(el.textContent).toContain("示例界面");
    expect(el.querySelector(".console-panel button")).toBeNull();
  });
});
```

在 `landing-hierarchy.test.ts`：
- 删除旧的 `"replaces flow step numbers with an icon pipeline"` 测试。
- 新增：

```ts
it("renders the three-step flow as a console", () => {
  expect(source).toContain("<FlowConsole");
  expect(source).not.toContain('class="flow-num"');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingFlow.test.ts src/landing-hierarchy.test.ts`
Expected: FAIL — 组件不存在 / 仍用旧 flow 标记。

- [ ] **Step 3: 实现组件**

`FlowConsole.vue`：
- `const { t, tm } = useI18n();`
- `steps = computed(() => tm("page.landing.flow") as Array<{ title: string; desc: string }>);`
- `chromeLabels = ["flowConsoleConnect", "flowConsoleBuild", "flowConsoleReview"] as const;`
- `chromeIcons = ["plug", "layers", "scale"] as const;`，放在每个 `.console-chrome` 左侧。
- 模板：`.flow-console` > `.console-sample`（`示例界面`）+ `<ol class="console-row">`。
- 每步 `<li class="console-step">`：
  - `.console-panel[aria-hidden="true"]` > `.console-chrome` + 内部分支。
  - `.console-title`、`.console-desc` 放在 panel 外。
- 三个 panel 内容：
  1. `.console-connectors`：REST / Elasticsearch / Solr 三行，状态 `已连接` / `模板` / `模板`；`.console-queries` 显示三个查询芯片。
  2. `.console-form`：查询集、HAI 模式、校准门禁三行；`.console-start` 是 `<span>`，不是 button。
  3. `.console-review`：低置信、类目重点、审计抽样三行，状态用 `.console-status`。
- CSS：桌面三列 `grid`、`gap:24px`；`.console-panel` 是唯一 1px 外框，`background:var(--surface)`，无嵌套卡片；连接线用 `.console-step:not(:last-child)::after` 横线，≤960px 转纵线。

`zh-CN.ts` 新增：
```ts
caseQueryHead: "无线降噪耳机",
caseQueryAttribute: "入耳式降噪耳机",
caseQueryLongTail: "适合小耳道的无线耳机",
flowConsoleConnect: "接入",
flowConsoleBuild: "建轮次",
flowConsoleReview: "复核",
flowConsoleConnected: "已连接",
flowConsoleTemplate: "模板",
flowConsoleQuerySet: "固定查询集",
flowConsoleDefault: "默认",
flowConsoleGate: "校准门禁 · 先行",
flowConsoleStart: "开始本轮",
flowConsoleLow: "低置信 · 转人工",
flowConsoleCategory: "类目重点 · 转人工",
flowConsoleAudit: "审计抽样 · 待抽检",
flowConsoleSampleUi: "示例界面",
```

- [ ] **Step 4: 接入 LandingPage**

- 导入 `FlowConsole`。
- 把 `02` section 内的 `<ol class="flow">...</ol>` 替换为 `<FlowConsole />`。
- 删除 `flowSteps`、`flowIcons`、`FlowStep` 接口。
- 删除 `.flow`、`.flow-step`、`.flow-title`、`.flow-desc`、`.flow .feature-icon` 样式。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingFlow.test.ts src/landing-hierarchy.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/components/landing/FlowConsole.vue packages/web/src/components/landing/landingFlow.test.ts packages/web/src/pages/LandingPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): add flow console"
```

---

### Task 6: 质量闸门

**Files:**
- Create: `packages/web/src/components/landing/QualityGates.vue`
- Create: `packages/web/src/components/landing/landingQuality.test.ts`
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-hierarchy.test.ts`

**Interfaces:**
- Consumes: `LandingIcon`、`page.landing.qc`、新增分支文案。
- Produces: `<QualityGates />`，渲染 4 个 `.gate-station`、4 个 `.gate-note`，`.gate-map` 为 `aria-hidden`。

- [ ] **Step 1: 写失败测试**

`landingQuality.test.ts`：

```ts
import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import QualityGates from "./QualityGates.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(QualityGates as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("quality gates", () => {
  it("renders four gate stations and four notes", () => {
    const el = mount();

    expect(el.querySelectorAll(".gate-station")).toHaveLength(4);
    expect(el.querySelectorAll(".gate-note")).toHaveLength(4);
    expect(el.querySelector(".gate-map")?.getAttribute("aria-hidden")).toBe("true");
    for (const title of ["校准门禁", "黄金题持续监测", "双盲与盲仲裁", "审计抽样"]) {
      expect(el.textContent).toContain(title);
    }
    expect(el.textContent).toContain("未达标 · 不进入评测");
    expect(el.textContent).toContain("分歧 · 转仲裁");
    expect(el.textContent).toContain("按比例抽检");
  });
});
```

在 `landing-hierarchy.test.ts` 加：

```ts
it("renders the quality gate map", () => {
  expect(source).toContain("<QualityGates");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingQuality.test.ts src/landing-hierarchy.test.ts`
Expected: FAIL — 组件不存在 / LandingPage 未引用。

- [ ] **Step 3: 实现组件**

`QualityGates.vue`：
- `qc = computed(() => tm("page.landing.qc") as Array<{ title: string; desc: string }>);`
- `icons = ["gate-check", "star-pulse", "blind-eye", "sample-grid"] as const;`
- `.quality-gates` > `.gate-map[aria-hidden="true"]` + `<ul class="gate-notes">`。
- `.gate-map` 内 4 个 `.gate-station`：
  1. `.gate-node--calibration`：门形节点 + 两张黄金题卡；分支标签 `qcGateFail`。
  2. `.gate-node--monitor`：CSS 折线/脉冲条 + 阈值虚线；标签 `qcDrift`。
  3. `.gate-node--blind`：两张匿名卡 `A / B` + 仲裁节点；标签 `qcDisagree`。
  4. `.gate-node--audit`：3×3 点阵，其中 2 个 `.is-on`；标签 `qcAuditBranch`。
- 每个 `.gate-note`：20px 图标（无边框）+ `.gate-title` + `.gate-desc`。
- CSS：`.gate-map` 横向四站，连接线 `--line-strong`；`.gate-notes` 四列，≤960px 2×2，≤640px 单列；`.gate-note` 无边框、无顶部线。

`zh-CN.ts` 新增：
```ts
qcGateFail: "未达标 · 不进入评测",
qcDrift: "准入 + 任务内混入",
qcDisagree: "分歧 · 转仲裁",
qcAuditBranch: "按比例抽检",
```

- [ ] **Step 4: 接入 LandingPage**

- 导入 `QualityGates`。
- 把 `05` section 内的 `<ul class="pillar-grid">...</ul>` 替换为 `<QualityGates />`。
- 删除 `qc` computed 与 `qcIcons`。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingQuality.test.ts src/landing-hierarchy.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/components/landing/QualityGates.vue packages/web/src/components/landing/landingQuality.test.ts packages/web/src/pages/LandingPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): add quality gate map"
```

---

### Task 7: AI 能力层

**Files:**
- Create: `packages/web/src/components/landing/AiCapabilityStack.vue`
- Create: `packages/web/src/components/landing/landingAiCapabilities.test.ts`
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-hierarchy.test.ts`

**Interfaces:**
- Consumes: `LandingIcon`、`page.landing.ai`、新增层名键。
- Produces: `<AiCapabilityStack />`，渲染 3 个 `.ai-layer`、5 个 `.ai-module`，`.ai-coming-soon` 恰好 1 个。

- [ ] **Step 1: 写失败测试**

`landingAiCapabilities.test.ts`：

```ts
import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import AiCapabilityStack from "./AiCapabilityStack.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(AiCapabilityStack as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("AI capability stack", () => {
  it("renders three layers and five capability modules", () => {
    const el = mount();

    expect(el.querySelectorAll(".ai-layer")).toHaveLength(3);
    expect(el.querySelectorAll(".ai-module")).toHaveLength(5);
    expect(el.querySelectorAll(".ai-coming-soon")).toHaveLength(1);
    for (const title of [
      "AI 级联",
      "多模型评测员",
      "增量复用",
      "开放 API 与 MCP",
      "AI 分析报告",
    ]) {
      expect(el.textContent).toContain(title);
    }
    expect(el.textContent).toContain("接口层");
    expect(el.textContent).toContain("编排层");
    expect(el.textContent).toContain("产出层");
    expect(el.textContent).toContain("CI / 外部 Agent");
  });
});
```

在 `landing-hierarchy.test.ts` 加：

```ts
it("replaces AI pillar cards with a capability stack", () => {
  expect(source).toContain("<AiCapabilityStack");
  expect(source).not.toContain("pillar--wide");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingAiCapabilities.test.ts src/landing-hierarchy.test.ts`
Expected: FAIL — 组件不存在 / 仍是旧 AI 卡片。

- [ ] **Step 3: 实现组件**

`AiCapabilityStack.vue`：
- `ai = computed(() => tm("page.landing.ai") as Array<{ title: string; desc: string; comingSoon?: boolean }>);`
- 图标映射：`["cascade", "model-stack", "recycle", "api", "report"]`。
- 模板：`.ai-stack` > 三个 `.ai-layer`：
  1. `.ai-layer--api`：`.ai-layer-label`（`aiLayerApi`）+ `.ai-api-row`，渲染 `ai[3]` 为一个 `.ai-module`（标题 + 图标），箭头后显示 `aiApiTarget`。
  2. `.ai-layer--orchestration`：`.ai-layer-label`（`aiLayerOrchestration`）+ 三个 `.ai-module`（`ai.slice(0, 3)`）。
  3. `.ai-layer--output`：`.ai-layer-label`（`aiLayerOutput`）+ 一个宽 `.ai-module`（`ai[4]`），含 `.ai-coming-soon`。
- 每个 `.ai-module` 含图标、`.ai-module-title`、`.ai-module-desc`。
- CSS：`.ai-stack` 是单一面板（1px 外框），三层之间 `gap:1px` + `background:var(--line)` 或短箭头；层内不嵌套卡片；≤640px 单列。
- `ai[3]` 和 `ai[4]` 不要在 middle layer 重复渲染。

`zh-CN.ts` 新增：
```ts
aiLayerApi: "接口层",
aiLayerOrchestration: "编排层",
aiLayerOutput: "产出层",
aiApiTarget: "CI / 外部 Agent",
```

- [ ] **Step 4: 接入 LandingPage 并改成分栏**

- 导入 `AiCapabilityStack`。
- `06` section 改为：

```html
<section id="ai" class="section">
  <div class="split-layout">
    <header class="section-head section-head--side">
      <span class="section-index" aria-hidden="true">06</span>
      <div class="section-head-main">
        <h2 class="section-title">{{ t("page.landing.aiTitle") }}</h2>
        <p class="section-note">{{ t("page.landing.aiNote") }}</p>
      </div>
    </header>
    <AiCapabilityStack />
  </div>
</section>
```

- 删除 `ai` computed 与 `aiIcons`；删除旧 AI `<ul class="pillar-grid">`。
- 新增 `.split-layout`：桌面 `grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.6fr); gap:56px; align-items:start;`；≤960px 单列 `gap:32px`。
- `.section-head--side`：`margin-bottom:0; align-items:flex-start;`。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingAiCapabilities.test.ts src/landing-hierarchy.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/components/landing/AiCapabilityStack.vue packages/web/src/components/landing/landingAiCapabilities.test.ts packages/web/src/pages/LandingPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): rebuild AI support as capability stack"
```

---

### Task 8: 部署拓扑

**Files:**
- Create: `packages/web/src/components/landing/DeployTopology.vue`
- Create: `packages/web/src/components/landing/landingDeploy.test.ts`
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/landing-hierarchy.test.ts`

**Interfaces:**
- Consumes: `LandingIcon`、`server/cloud/database`、新增部署拓扑键。
- Produces: `<DeployTopology />`，渲染 2 个 `.deploy-option`，包含真实栈标签与 `AGPL-3.0`。

- [ ] **Step 1: 写失败测试**

`landingDeploy.test.ts`：

```ts
import { createApp, type Component } from "vue";
import { beforeEach, describe, expect, it } from "vitest";

import { i18n } from "../../i18n";
import DeployTopology from "./DeployTopology.vue";

function mount(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(DeployTopology as Component);
  app.use(i18n);
  app.mount(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("deploy topology", () => {
  it("shows self-host and Cloudflare options with the real stack", () => {
    const el = mount();

    expect(el.querySelectorAll(".deploy-option")).toHaveLength(2);
    for (const label of [
      "Docker",
      "Node 22",
      "SQLite",
      "PostgreSQL",
      "Cloudflare",
      "D1",
      "KV",
      "Queues",
      "AGPL-3.0",
    ]) {
      expect(el.textContent).toContain(label);
    }
  });
});
```

在 `landing-hierarchy.test.ts` 加：

```ts
it("renders the deploy topology", () => {
  expect(source).toContain("<DeployTopology");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingDeploy.test.ts src/landing-hierarchy.test.ts`
Expected: FAIL — 组件不存在 / LandingPage 未引用。

- [ ] **Step 3: 实现组件**

`DeployTopology.vue`：
- `.deploy-topology` > `.deploy-options` > 两个 `.deploy-option`：
  1. `.deploy-option--self`：标题 `deploySelfHost` + `server` 图标；流程 `deployRuntimeNode` → `deploySameOrigin` → `deployData`（`SQLite / PostgreSQL`）。
  2. `.deploy-option--cf`：标题 `deployCloudflare` + `cloud` 图标；流程 `deployRuntimeCf` → `deployCfData`（`D1 / KV / Queues / AI`）。
- 底部 `.deploy-stack-line` 显示 `deployStackLine`。
- 无嵌套卡片；`.deploy-option` 之间用间距与背景区分，不加顶线；`.deploy-stack-line` 是 mono 文本，不用带边框标签条。
- 图标 `database` 可放在数据节点旁；`server` / `cloud` 放在标题旁。

`zh-CN.ts` 新增：
```ts
deploySelfHost: "自托管",
deployCloudflare: "Cloudflare",
deployRuntimeNode: "Docker / Node 22",
deployRuntimeCf: "Workers",
deployData: "SQLite / PostgreSQL",
deployCfData: "D1 / KV / Queues / AI",
deploySameOrigin: "同源 Web + API",
deployStackLine: "Docker · Node 22 · SQLite / PostgreSQL · Cloudflare · AGPL-3.0",
```

- [ ] **Step 4: 接入 LandingPage**

- 导入 `DeployTopology`。
- `07` section 改为：

```html
<section id="deploy" class="section section--band">
  <div class="split-layout">
    <div class="deploy-copy">
      <header class="section-head section-head--side">
        <span class="section-index" aria-hidden="true">07</span>
        <div class="section-head-main">
          <h2 class="section-title">{{ t("page.landing.deployTitle") }}</h2>
        </div>
      </header>
      <p class="deploy-note">{{ t("page.landing.deployNote") }}</p>
      <a class="deploy-link" :href="GITHUB_URL" target="_blank" rel="noopener">
        GitHub <span aria-hidden="true">↗</span>
      </a>
    </div>
    <DeployTopology />
  </div>
</section>
```

- 删除 `deployStack`、旧 `.deploy-grid`、`.deploy-main`、`.deploy-side`、`.deploy-stack` 标记与样式；保留 `.deploy-note`、`.deploy-link`。
- `.deploy-copy`：`display:flex; flex-direction:column; gap:20px; min-width:0;`。

- [ ] **Step 5: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/landing/landingDeploy.test.ts src/landing-hierarchy.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add packages/web/src/components/landing/DeployTopology.vue packages/web/src/components/landing/landingDeploy.test.ts packages/web/src/pages/LandingPage.vue packages/web/src/locales/zh-CN.ts packages/web/src/landing-hierarchy.test.ts
git commit -m "feat(web): add deploy topology"
```

---

### Task 9: 清理、响应式与视觉验证

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/components/landing/ModeGrid.vue`（仅间距）
- Modify: `packages/web/src/landing-hierarchy.test.ts`
- Verify: 全量测试、构建、375/960/1440 截图、Lighthouse

**Interfaces:**
- Produces: 无死代码的 LandingPage；桌面章节 `80vh`；HAI 卡片内边距 24px；三档响应式通过。

- [ ] **Step 1: 加死代码断言**

`landing-hierarchy.test.ts` 追加：

```ts
it("leaves no old ladder or pillar layout behind", () => {
  expect(source).not.toContain("pillar-grid");
  expect(source).not.toContain("pillar--wide");
  expect(source).not.toContain('class="flow-num"');
  expect(source).not.toContain("mode-index");
  expect(source).not.toContain("mode-ladder");
  expect(source).not.toContain("modes-block");
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd packages/web && pnpm vitest run src/landing-hierarchy.test.ts`
Expected: FAIL — 仍残留 `pillar-grid` / `modes-block` 等。

- [ ] **Step 3: 删除死代码并收尾**

- 删除 `LandingPage.vue` 中不再使用的 `.pillar-grid`、`.pillar`、`.pillar--wide`、`.pillar-title-line`、`.pillar-badge`、`.pillar-desc`、`.feature-icon`、`.modes-block`、`.subsection-head`、`.subsection-title` 及旧 deploy 样式。
- 确认 script 中不再有 `pains`、`flowSteps`、`flowIcons`、`qc`、`ai`、`painIcons`、`qcIcons`、`aiIcons`、`deployStack`、`FlowStep`、`Pillar`。
- `ModeGrid.vue`：桌面 `.mode-card` padding 从 20px 改为 24px；≤640px 仍 16px。
- 检查 `.section` 在 ≥1025px 为 `min-height:80vh`，≤960px 为 `auto`。
- 保持 `.section--band` 的 `box-shadow` / `clip-path` 实现；验证它不产生横向滚动且不影响 sticky nav。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm test`
Expected: 全部通过（预计 57 个测试文件；以实际为准）。

- [ ] **Step 5: 构建**

Run: `cd packages/web && pnpm build`
Expected: `✓ built`，仅保留既有 chunk-size warning。

- [ ] **Step 6: 三档视觉走查**

启动：`cd packages/web && pnpm dev --port 5199`。

在 375、960、1440 三档检查：
- `document.documentElement.scrollWidth === window.innerWidth`
- `01/03/05/07` 的 `--surface` 背景带铺满两侧
- 痛点三联图在 375 单列；流程三屏在 960 以下单列；质控图注在 960 为 2×2、640 以下单列；AI 与部署在 960 以下上下堆叠
- HAI 2×2 在桌面成立，640 以下单列
- Hero/运行台/结果表都显示耳机查询；无风扇/iPhone/保温杯残留
- 静态“开始本轮”不可聚焦，图解无 button

Expected: 三档均无页面级横向溢出，章节高度与连接线符合设计。

- [ ] **Step 7: Lighthouse**

用 Review 面板浏览器 Lighthouse 检查 `http://localhost:5199/`。
Expected: Accessibility / Best Practices / SEO 均为 1.0。

- [ ] **Step 8: 提交**

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/components/landing/ModeGrid.vue packages/web/src/landing-hierarchy.test.ts
git commit -m "refactor(web): finish landing dossier layout"
```

---

## Plan Self-Review

- **Spec coverage:** 七个章节、五个新组件、案例带、80vh、背景带、去线、响应式、可访问性、PostgreSQL 保留、测试与 Lighthouse 均对应到任务。
- **Step scan:** 每个任务先写测试、确认失败，再实现、确认通过、提交；CSS 视觉项由截图与 Lighthouse 验收。
- **Type consistency:** `PainsTriptych` / `FlowConsole` / `QualityGates` / `AiCapabilityStack` / `DeployTopology` 均为无 props 组件；`LandingIconName` 新增 `server/cloud/database` 并在部署任务消费。
- **Review Focus:** 375 长查询、960 断点、背景带溢出、可访问性、案例一致性均有对应任务或验证步骤。
- **Proportion:** 计划以接口、DOM 契约与测试为主，未逐行抄写组件实现。
