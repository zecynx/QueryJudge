# QueryJudge 浅色主题与主色分级 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地全站浅色/深色主题、跟随系统 + 手动切换、浅色 logo，并把深色主色拆成「文字蓝」与「填充蓝」，同时修正 tint/选中态的对比度。

**Architecture:** `:root` 默认浅色，`html.dark` 覆盖深色；`useTheme` 负责偏好持久化与系统监听；`BrandLockup` 用 CSS 在深浅 logo 间切换；Element Plus 的 `--el-color-primary` 继续承担文字/小控件，所有实心填充改走 `--accent-fill` / `--on-accent`。

**Tech Stack:** Vue 3 + TypeScript、Element Plus 2.14.8、Vitest、Vite、CSS custom properties。

**Spec:** `docs/superpowers/specs/2026-12-07-light-theme-design.md`

## Global Constraints

- 色值、token 名、对比度目标逐字来自 spec；不自行微调。若必须改，先改 spec。
- `:root` = 浅色；`html.dark` = 深色。Task 1–3 暂时保留 `.dark-surface` 以维持公共页深色；Task 4 全部移除。
- 主题存储 key：`qj-theme`；首次访问跟随 `prefers-color-scheme`；手动切换后持久化。
- 不新增依赖；不引入 polyfill。`color-mix` 已在现有代码使用。
- 不改后端、API、路由、判定语义、i18n 结构、页面布局。
- 页面只从 `src/ui` 导入控件，不直接 `import "element-plus"`；`src/ui/primitives` 和主题组件例外。
- 每个任务结束跑对应测试并提交；最终跑 `pnpm test` 与 `pnpm build`。
- 测试命令默认在 `packages/web` 下执行（`process.cwd()` 依赖这一点）。
- 用户目检确认前不推送 origin。

## Review Focus

1. **首次访问的系统主题与存储**：无 `qj-theme` 时 OS 浅色应得到浅色、OS 深色应得到深色；手动切换后刷新保持；localStorage 不可用不崩。测试落在 Task 2。
2. **切换主题时 Element Plus 弹层/下拉已打开**：主题 class 必须挂在 `documentElement`，teleport 到 body 的弹层才能一起变。测试落在 Task 2/4，目检补弹层。
3. **浅色 logo 在非纯白背景上的白 counter**：不能出现整张白底矩形；白 counter 只应是字母内部极小的近似白。测试落在 Task 3。
4. **实心选中态与 tint 文字**：radio/checkbox/switch/分页/日期选中日不能出现白字压浅蓝；tint 上的 accent/status 文字必须用 on-tint 强变体。测试落在 Task 1/5/6。
5. **窄屏登录/Setup 的主题按钮**：固定右上角按钮不得压住品牌或表单。测试落在 Task 4 的 CSS 断言，目检补窄屏。

---

### Task 1: 主题 token 与 Element Plus 映射基础

**Files:**
- Modify: `packages/web/src/ui/tokens.css`
- Modify: `packages/web/src/ui/theme.css`
- Modify: `packages/web/src/ui/primitives/AppButton.vue`
- Modify: `packages/web/src/ui/brandAccent.test.ts`
- Create: `packages/web/src/ui/themeContrast.test.ts`

**Interfaces:**
- Produces: 全部主题 token（浅色/深色），后续任务只消费这些名字：
  `--bg`、`--surface`、`--surface-raised`、`--surface-hover`、`--overlay`、`--line`、`--line-strong`、`--text`、`--text-muted`、`--text-faint`、`--accent`、`--accent-strong`、`--accent-on-tint`、`--accent-fill`、`--accent-fill-hover`、`--accent-fill-active`、`--on-accent`、`--accent-soft`、`--focus`、`--success`、`--success-on-tint`、`--warning`、`--warning-on-tint`、`--danger`、`--danger-on-tint`、`--info`、`--info-on-tint`、`--danger-fill`、`--danger-fill-hover`、`--danger-fill-active`、`--on-danger`、`--warning-fill`、`--warning-fill-hover`、`--warning-fill-active`、`--on-warning`、`--grade-0..3`、`--on-grade`、字体/间距/圆角/动效。
- Produces: `theme.css` 的共享 Element Plus 映射、填充按钮/禁用态、focus outline。

- [ ] **Step 1: 写失败测试**

更新 `src/ui/brandAccent.test.ts` 为：

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const tokens = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");
const theme = readFileSync(resolve(process.cwd(), "src/ui/theme.css"), "utf8");
const appButton = readFileSync(resolve(process.cwd(), "src/ui/primitives/AppButton.vue"), "utf8");
const all = tokens + theme;

describe("brand accent is the logo blue", () => {
  it("light scope uses the light-logo blue and solid fill family", () => {
    expect(tokens).toContain("--accent: #0267FE");
    expect(tokens).toContain("--accent-strong: #0252CC");
    expect(tokens).toContain("--accent-fill: #0267FE");
    expect(tokens).toContain("--accent-fill-hover: #0252CC");
    expect(tokens).toContain("--accent-fill-active: #013E9E");
    expect(tokens).toContain("--on-accent: #FFFFFF");
  });

  it("dark scope keeps the light-blue text accent and adds the deep fill", () => {
    expect(tokens).toContain("--accent: #68A8FD");
    expect(tokens).toContain("--accent-strong: #4593F2");
    expect(tokens).toContain("--accent-fill: #2E6BE0");
    expect(tokens).toContain("--accent-fill-hover: #3370E6");
    expect(tokens).toContain("--accent-fill-active: #2A63D4");
    expect(tokens).toContain("--focus: #68A8FD");
  });

  it("ships the tint and status foreground tokens", () => {
    for (const value of [
      "--accent-on-tint: #0252CC",
      "--success-on-tint: #166534",
      "--warning-on-tint: #92400E",
      "--info-on-tint: #475569",
      "--danger-on-tint: #BE123C",
      "--on-grade: #FFFFFF",
    ]) {
      expect(tokens).toContain(value);
    }
  });

  it("defines the light and dark surfaces", () => {
    expect(tokens).toContain("--bg: #FAFAF7");
    expect(tokens).toContain("--surface: #FFFFFF");
    expect(tokens).toContain("--text: #1A1D21");
    expect(tokens).toContain("--bg: #09090b");
    expect(tokens).toContain("--text: #fafafa");
  });

  it("element-plus light tints moved to the blue scale", () => {
    for (const v of ["#93c5fd", "#bfdbfe", "#dbeafe", "#eff6ff"]) {
      expect(all).toContain(v);
    }
  });

  it("leaves no indigo values behind", () => {
    for (const old of [
      "#818cf8",
      "#6366f1",
      "#a5b4fc",
      "#c7d2fe",
      "#e0e7ff",
      "#eef2ff",
      "#f5f3ff",
      "129, 140, 248",
      "129,140,248",
    ]) {
      expect(all).not.toContain(old);
    }
  });

  it("maps buttons, focus and derived colors", () => {
    expect(theme).toContain("--el-color-primary: var(--accent)");
    expect(theme).toContain("--el-color-primary-dark-2: var(--accent-strong)");
    expect(theme).toContain("--el-color-primary-light-9: var(--accent-soft)");
    expect(theme).toContain(".el-button--primary:not(.is-text)");
    expect(theme).toContain("--el-button-bg-color: var(--accent-fill)");
    expect(theme).toContain("--el-button-hover-bg-color: var(--accent-fill-hover)");
    expect(theme).toContain("--el-button-outline-color: var(--focus)");
  });

  it("uses semantic foregrounds in AppButton", () => {
    expect(appButton).toContain("--el-button-text-color: var(--on-accent)");
    expect(appButton).toContain("--el-button-text-color: var(--on-danger)");
  });
});
```

新建 `src/ui/themeContrast.test.ts`：

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((offset) =>
    channel(Number.parseInt(value.slice(offset, offset + 2), 16)),
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

function blend(foreground: string, background: string, alpha: number): string {
  const parse = (hex: string) =>
    [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  const [r1, g1, b1] = parse(foreground);
  const [r2, g2, b2] = parse(background);
  const mix = (a: number, b: number) => Math.round(a * alpha + b * (1 - alpha));
  return `#${[mix(r1, r2), mix(g1, g2), mix(b1, b2)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

const tokens = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");

describe("theme contrast", () => {
  it("keeps light body and metadata text at AA", () => {
    expect(contrast("#1A1D21", "#FAFAF7")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#4F5763", "#FAFAF7")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#636C79", "#FAFAF7")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#0267FE", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps filled buttons readable in both themes", () => {
    expect(contrast("#FFFFFF", "#0267FE")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#0252CC")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#2E6BE0")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#3370E6")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#2A63D4")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#2E6BE0", "#09090B")).toBeGreaterThanOrEqual(3);
  });

  it("keeps status fills readable", () => {
    expect(contrast("#FFFFFF", "#BE123C")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#FFFFFF", "#B45309")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#09090B", "#FB7185")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#09090B", "#FBBF24")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps text on tint readable in light mode", () => {
    expect(contrast("#0252CC", blend("#0267FE", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#166534", blend("#15803D", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#92400E", blend("#B45309", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#475569", blend("#64748B", "#FFFFFF", 0.08))).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps grade and focus colors accessible", () => {
    for (const grade of ["#6B7280", "#C2410C", "#A16207", "#15803D"]) {
      expect(contrast("#FFFFFF", grade)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("#0267FE", "#FFFFFF")).toBeGreaterThanOrEqual(3);
    expect(contrast("#68A8FD", "#09090B")).toBeGreaterThanOrEqual(3);
  });

  it("pins the exact light/dark token values", () => {
    for (const token of [
      "--bg: #FAFAF7",
      "--surface: #FFFFFF",
      "--surface-raised: #F4F4EF",
      "--surface-hover: #EDEDE7",
      "--line: #E3E4DE",
      "--line-strong: #C9CCC5",
      "--text: #1A1D21",
      "--text-muted: #4F5763",
      "--text-faint: #636C79",
      "--accent: #0267FE",
      "--accent-fill: #2E6BE0",
      "--success: #15803D",
      "--warning: #B45309",
      "--danger: #BE123C",
      "--info: #64748B",
      "--grade-0: #6B7280",
      "--grade-1: #C2410C",
      "--grade-2: #A16207",
      "--grade-3: #15803D",
    ]) {
      expect(tokens).toContain(token);
    }
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/brandAccent.test.ts src/ui/themeContrast.test.ts`
Expected: FAIL — 新 token 与映射尚不存在。

- [ ] **Step 3: 重写 `tokens.css`**

结构固定为：

```css
/* QueryJudge UI tokens. Light is the default; html.dark overrides. */
:root {
  color-scheme: light;

  /* surface/text/line/accent/status/grade/font/space/radius/motion
   * 逐字使用 spec §浅色 tokens 与 §字体/间距。 */
  --bg: #FAFAF7;
  --surface: #FFFFFF;
  --surface-raised: #F4F4EF;
  --surface-hover: #EDEDE7;
  --overlay: rgba(26, 29, 33, 0.32);
  --line: #E3E4DE;
  --line-strong: #C9CCC5;
  --text: #1A1D21;
  --text-muted: #4F5763;
  --text-faint: #636C79;

  --accent: #0267FE;
  --accent-strong: #0252CC;
  --accent-on-tint: #0252CC;
  --accent-fill: #0267FE;
  --accent-fill-hover: #0252CC;
  --accent-fill-active: #013E9E;
  --on-accent: #FFFFFF;
  --accent-soft: rgba(2, 103, 254, 0.08);
  --focus: #0267FE;

  --success: #15803D;
  --success-on-tint: #166534;
  --warning: #B45309;
  --warning-on-tint: #92400E;
  --danger: #BE123C;
  --danger-on-tint: #BE123C;
  --info: #64748B;
  --info-on-tint: #475569;

  --danger-fill: #BE123C;
  --danger-fill-hover: #A30F33;
  --danger-fill-active: #8A0C2B;
  --on-danger: #FFFFFF;
  --warning-fill: #B45309;
  --warning-fill-hover: #92400E;
  --warning-fill-active: #78350F;
  --on-warning: #FFFFFF;

  --grade-0: #6B7280;
  --grade-1: #C2410C;
  --grade-2: #A16207;
  --grade-3: #15803D;
  --on-grade: #FFFFFF;

  --font-sans: "Inter", system-ui, -apple-system, "PingFang SC", sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-6: 24px;
  --space-8: 32px;
  --space-12: 48px;
  --radius: 0px;
  --motion: 140ms cubic-bezier(0.2, 0, 0, 1);

  --paper: var(--bg);
  --ink: var(--text);
  --ink-soft: var(--text-muted);
}

/* 过渡期保留 .dark-surface；Task 4 移除。 */
html.dark,
.dark-surface {
  color-scheme: dark;

  --bg: #09090b;
  --surface: #111113;
  --surface-raised: #18181b;
  --surface-hover: #1f1f23;
  --overlay: rgba(9, 9, 11, 0.72);
  --line: #27272a;
  --line-strong: #3f3f46;
  --text: #fafafa;
  --text-muted: #a1a1aa;
  --text-faint: #71717a;

  --accent: #68A8FD;
  --accent-strong: #4593F2;
  --accent-on-tint: #68A8FD;
  --accent-fill: #2E6BE0;
  --accent-fill-hover: #3370E6;
  --accent-fill-active: #2A63D4;
  --on-accent: #FFFFFF;
  --accent-soft: rgba(104, 168, 253, 0.12);
  --focus: #68A8FD;

  --success: #4ade80;
  --success-on-tint: #4ade80;
  --warning: #fbbf24;
  --warning-on-tint: #fbbf24;
  --danger: #fb7185;
  --danger-on-tint: #fb7185;
  --info: #a1a1aa;
  --info-on-tint: #a1a1aa;

  --danger-fill: #FB7185;
  --danger-fill-hover: #FC8A9B;
  --danger-fill-active: #F85D75;
  --on-danger: #09090B;
  --warning-fill: #FBBF24;
  --warning-fill-hover: #FCD34D;
  --warning-fill-active: #F59E0B;
  --on-warning: #09090B;

  --grade-0: #71717a;
  --grade-1: #fb923c;
  --grade-2: #facc15;
  --grade-3: #4ade80;
  --on-grade: #09090B;

  --paper: var(--bg);
  --ink: var(--text);
  --ink-soft: var(--text-muted);
}

html,
body {
  background: var(--bg);
  color: var(--text);
}

body {
  font-family: var(--font-sans);
}
```

Note: 深色原有 surface/line/text/status/grade 值保持不变；只新增 fill/on/on-tint 与 focus 实心值。`tokens.css` 不再定义任何 `--el-*` 变量。

- [ ] **Step 4: 重写 `theme.css`**

结构：

```css
/* Shared Element Plus mapping.
 * 同时挂到 html.dark，覆盖 Element Plus dark css-vars 的同名变量。 */
:root,
html.dark,
.dark-surface {
  --el-color-primary: var(--accent);
  --el-color-primary-dark-2: var(--accent-strong);

  --el-color-success: var(--success);
  --el-color-warning: var(--warning);
  --el-color-danger: var(--danger);
  --el-color-error: var(--danger);
  --el-color-info: var(--info);

  --el-color-success-light-8: color-mix(in srgb, var(--success) 18%, transparent);
  --el-color-success-light-9: color-mix(in srgb, var(--success) 10%, transparent);
  /* warning/danger/error/info 同理，light-8 18% / light-9 10% */

  --el-bg-color: var(--surface);
  --el-bg-color-page: var(--bg);
  --el-bg-color-overlay: var(--surface-raised);
  --el-text-color-primary: var(--text);
  --el-text-color-regular: var(--text);
  --el-text-color-secondary: var(--text-muted);
  --el-text-color-placeholder: var(--text-faint);
  --el-fill-color: var(--surface-raised);
  --el-fill-color-light: var(--surface-raised);
  --el-fill-color-lighter: var(--surface);
  --el-fill-color-extra-light: var(--surface);
  --el-fill-color-dark: var(--surface-hover);
  --el-fill-color-darker: var(--surface-hover);
  --el-fill-color-blank: var(--surface);
  --el-input-bg-color: var(--surface);
  --el-input-border-color: var(--line);
  --el-input-text-color: var(--text);
  --el-input-placeholder-color: var(--text-faint);
  --el-disabled-bg-color: var(--surface-raised);
  --el-disabled-text-color: var(--text-faint);
  --el-border-color: var(--line);
  --el-border-color-light: var(--line);
  --el-border-color-lighter: var(--line);
  --el-border-color-extra-light: var(--line);
  --el-border-color-dark: var(--line-strong);
  --el-border-color-darker: var(--line-strong);
  --el-border-color-hover: var(--line-strong);
  --el-mask-color: var(--overlay);
  --el-dialog-bg-color: var(--surface);
  --el-card-bg-color: var(--surface);
  --el-table-bg-color: var(--surface);
  --el-table-tr-bg-color: var(--surface);
  --el-table-header-bg-color: var(--surface-raised);
  --el-table-row-hover-bg-color: var(--surface-hover);
  --el-table-border-color: var(--line);
  --el-table-text-color: var(--text);
  --el-popover-bg-color: var(--surface-raised);
  --el-border-radius-base: 0;
  --el-border-radius-small: 0;
  --el-border-radius-round: 0;
  --el-box-shadow-light: none;
  --el-box-shadow: none;
}

:root {
  --el-color-primary-light-3: #93c5fd;
  --el-color-primary-light-5: #bfdbfe;
  --el-color-primary-light-7: #dbeafe;
  --el-color-primary-light-8: #eff6ff;
  --el-color-primary-light-9: #f0f7ff;
}

html.dark,
.dark-surface {
  --el-color-primary-light-3: #93c5fd;
  --el-color-primary-light-5: #bfdbfe;
  --el-color-primary-light-7: #dbeafe;
  --el-color-primary-light-8: #eff6ff;
  --el-color-primary-light-9: var(--accent-soft);
}

.el-button {
  --el-button-outline-color: var(--focus);
}

/* 三组实心按钮统一接管；disabled 统一为中性浅底。 */
.el-button--primary:not(.is-text):not(.is-link):not(.is-plain) {
  --el-button-text-color: var(--on-accent);
  --el-button-hover-text-color: var(--on-accent);
  --el-button-active-text-color: var(--on-accent);
  --el-button-bg-color: var(--accent-fill);
  --el-button-border-color: var(--accent-fill);
  --el-button-hover-bg-color: var(--accent-fill-hover);
  --el-button-hover-border-color: var(--accent-fill-hover);
  --el-button-active-bg-color: var(--accent-fill-active);
  --el-button-active-border-color: var(--accent-fill-active);
}
.el-button--danger:not(.is-text):not(.is-link):not(.is-plain) {
  --el-button-text-color: var(--on-danger);
  --el-button-hover-text-color: var(--on-danger);
  --el-button-active-text-color: var(--on-danger);
  --el-button-bg-color: var(--danger-fill);
  --el-button-border-color: var(--danger-fill);
  --el-button-hover-bg-color: var(--danger-fill-hover);
  --el-button-hover-border-color: var(--danger-fill-hover);
  --el-button-active-bg-color: var(--danger-fill-active);
  --el-button-active-border-color: var(--danger-fill-active);
}
.el-button--warning:not(.is-text):not(.is-link):not(.is-plain) {
  --el-button-text-color: var(--on-warning);
  --el-button-hover-text-color: var(--on-warning);
  --el-button-active-text-color: var(--on-warning);
  --el-button-bg-color: var(--warning-fill);
  --el-button-border-color: var(--warning-fill);
  --el-button-hover-bg-color: var(--warning-fill-hover);
  --el-button-hover-border-color: var(--warning-fill-hover);
  --el-button-active-bg-color: var(--warning-fill-active);
  --el-button-active-border-color: var(--warning-fill-active);
}
.el-button--primary.is-disabled,
.el-button--danger.is-disabled,
.el-button--warning.is-disabled {
  --el-button-disabled-bg-color: var(--surface-hover);
  --el-button-disabled-border-color: var(--line);
  --el-button-disabled-text-color: var(--text-faint);
}
```

- [ ] **Step 5: 更新 `AppButton.vue` 的语义前景色**

把原来的 `.app-button--primary, .app-button--danger` 合并块拆成：

```css
.app-button--primary {
  --el-button-text-color: var(--on-accent);
  --el-button-hover-text-color: var(--on-accent);
  --el-button-active-text-color: var(--on-accent);
}

.app-button--danger {
  --el-button-text-color: var(--on-danger);
  --el-button-hover-text-color: var(--on-danger);
  --el-button-active-text-color: var(--on-danger);
}
```

- [ ] **Step 6: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/brandAccent.test.ts src/ui/themeContrast.test.ts`
Expected: PASS.

- [ ] **Step 7: 全量回归**

Run: `cd packages/web && pnpm test`
Expected: 全部通过（现有测试不应因 token 基础改动失败；若 `authSetup` 仍断言 `.dark-surface`，本任务保持它，Task 4 再改）。

- [ ] **Step 8: Commit**

```bash
git add packages/web/src/ui/tokens.css packages/web/src/ui/theme.css packages/web/src/ui/primitives/AppButton.vue packages/web/src/ui/brandAccent.test.ts packages/web/src/ui/themeContrast.test.ts
git commit -m "feat(web): add light/dark tokens and solid button fills"
```

---

### Task 2: 主题偏好 composable 与 ThemeToggle

**Files:**
- Create: `packages/web/src/composables/useTheme.ts`
- Create: `packages/web/src/components/ThemeToggle.vue`
- Create: `packages/web/src/composables/useTheme.test.ts`
- Create: `packages/web/src/components/ThemeToggle.test.ts`
- Modify: `packages/web/src/locales/zh-CN.ts`

**Interfaces:**
- `export type Theme = "light" | "dark"`
- `export const THEME_STORAGE_KEY = "qj-theme"`
- `export function resolveTheme(stored: string | null, systemDark: boolean): Theme`
- `export function applyTheme(theme: Theme): void`
- `export function setTheme(theme: Theme): void`
- `export function toggleTheme(): void`
- `export function initTheme(): void`
- `export function useTheme(): { theme: Readonly<Ref<Theme>>; isDark: ComputedRef<boolean>; setTheme: (theme: Theme) => void; toggleTheme: () => void }`

- [ ] **Step 1: 写失败测试**

`src/composables/useTheme.test.ts`：

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyTheme,
  initTheme,
  resolveTheme,
  setTheme,
  toggleTheme,
  useTheme,
} from "./useTheme";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
});

describe("theme resolution", () => {
  it("uses the stored preference first", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("falls back to the system value for missing/invalid storage", () => {
    expect(resolveTheme(null, true)).toBe("dark");
    expect(resolveTheme(null, false)).toBe("light");
    expect(resolveTheme("bogus", true)).toBe("dark");
  });
});

describe("theme application", () => {
  it("toggles the html dark class", () => {
    applyTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    applyTheme("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("persists manual choices", () => {
    setTheme("dark");
    expect(localStorage.getItem("qj-theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    toggleTheme();
    expect(localStorage.getItem("qj-theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("follows system preference when nothing is stored", () => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn() }),
    });
    initTheme();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("lets a stored choice win over the system", () => {
    localStorage.setItem("qj-theme", "light");
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn() }),
    });
    initTheme();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("survives blocked storage", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => initTheme()).not.toThrow();
    getItem.mockRestore();

    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => setTheme("dark")).not.toThrow();
    setItem.mockRestore();
  });

  it("exposes a reactive theme", () => {
    setTheme("dark");
    const { theme, isDark } = useTheme();
    expect(theme.value).toBe("dark");
    expect(isDark.value).toBe(true);
  });
});
```

`src/components/ThemeToggle.test.ts`：

```ts
import { createApp, type App as VueApp } from "vue";
import { afterEach, describe, expect, it } from "vitest";

import { i18n } from "../i18n";
import { setTheme } from "../composables/useTheme";
import ThemeToggle from "./ThemeToggle.vue";

const mounted: VueApp[] = [];

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
  document.documentElement.classList.remove("dark");
  localStorage.clear();
});

describe("ThemeToggle", () => {
  it("switches theme and updates its accessible label", () => {
    setTheme("dark");
    const el = document.createElement("div");
    document.body.appendChild(el);
    const app = createApp(ThemeToggle);
    app.use(i18n);
    app.mount(el);
    mounted.push(app);

    const button = el.querySelector<HTMLButtonElement>(".theme-toggle");
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe(i18n.global.t("theme.toLight"));

    button?.click();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("qj-theme")).toBe("light");
    expect(button?.getAttribute("aria-label")).toBe(i18n.global.t("theme.toDark"));
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/composables/useTheme.test.ts src/components/ThemeToggle.test.ts`
Expected: FAIL — 模块与组件不存在。

- [ ] **Step 3: 实现 `useTheme.ts`**

固定行为：
- 模块级 `const currentTheme = ref<Theme>("light")`，不在 import 时读 `localStorage`。
- `readStoredTheme()` 用 try/catch；只接受 `"light"`/`"dark"`。
- `systemPrefersDark()` 用 `window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false`。
- `applyTheme()` 只做 `document.documentElement.classList.toggle("dark", theme === "dark")`。
- `setTheme()` 更新 ref、apply、写 storage（try/catch）。
- `toggleTheme()` 先确保初始化，再 `setTheme(currentTheme.value === "dark" ? "light" : "dark")`。
- `initTheme()` 每次重新解析 `stored ?? system`，apply；只挂一次 `matchMedia("change")` 监听；监听回调里只有 `!readStoredTheme()` 时才跟随系统。
- `useTheme()` 懒初始化（`initialized` 标志），返回 `readonly(currentTheme)`、`computed(() => currentTheme.value === "dark")`、`setTheme`、`toggleTheme`。

- [ ] **Step 4: 实现 `ThemeToggle.vue` 与 i18n**

`src/locales/zh-CN.ts` 顶层新增：

```ts
theme: {
  toLight: "切换到浅色主题",
  toDark: "切换到深色主题",
},
```

组件：
- 导入 `Moon`、`Sunny` from `@element-plus/icons-vue`，`ElIcon` from `element-plus`。
- `<button class="theme-toggle" type="button" :aria-label="label" :title="label" @click="toggleTheme">`
- `isDark` 时显示 `Moon`，否则 `Sunny`。
- 样式 28×28、`border: 1px solid var(--line)`、透明底；hover `--surface-hover`/`--line-strong`/`--text`；focus `outline: 2px solid var(--focus); outline-offset: 2px;`。

- [ ] **Step 5: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/composables/useTheme.test.ts src/components/ThemeToggle.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/web/src/composables/useTheme.ts packages/web/src/composables/useTheme.test.ts packages/web/src/components/ThemeToggle.vue packages/web/src/components/ThemeToggle.test.ts packages/web/src/locales/zh-CN.ts
git commit -m "feat(web): add theme preference and toggle"
```

---

### Task 3: 浅色 logo 资产与 BrandLockup

**Files:**
- Modify: `packages/web/public/logo-lockup-light.svg`
- Create: `packages/web/src/components/BrandLockup.vue`
- Create: `packages/web/src/components/BrandLockup.test.ts`
- Modify: `packages/web/src/pages/brandLogo.test.ts`（只改资产断言，页面使用断言留到 Task 4）

**Interfaces:**
- `BrandLockup` props：`width: number`、`height: number`、`alt?: string`（默认 `"QueryJudge"`）。
- 渲染两个 `<img>`：`.brand-mark__dark` → `/logo-lockup.svg`；`.brand-mark__light` → `/logo-lockup-light.svg`。
- 默认显示浅色；`html.dark` 显示深色。

- [ ] **Step 1: 写失败测试**

`src/components/BrandLockup.test.ts`：

```ts
import { createApp, type App as VueApp, type Component } from "vue";
import { afterEach, describe, expect, it } from "vitest";

import BrandLockup from "./BrandLockup.vue";
import source from "./BrandLockup.vue?raw";

const mounted: VueApp[] = [];

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

function mount(props: Record<string, unknown> = {}): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(BrandLockup as Component, props);
  app.mount(el);
  mounted.push(app);
  return el;
}

describe("BrandLockup", () => {
  it("renders both theme variants at the requested size", () => {
    const el = mount({ width: 108, height: 17 });
    const images = el.querySelectorAll<HTMLImageElement>(".brand-mark img");
    expect(images).toHaveLength(2);
    expect(images[0]?.getAttribute("src")).toBe("/logo-lockup.svg");
    expect(images[0]?.getAttribute("alt")).toBe("QueryJudge");
    expect(images[0]?.getAttribute("width")).toBe("108");
    expect(images[0]?.getAttribute("height")).toBe("17");
    expect(images[1]?.getAttribute("src")).toBe("/logo-lockup-light.svg");
  });

  it("switches variants with the html dark class", () => {
    expect(source).toContain("html:not(.dark)");
    expect(source).toContain(".brand-mark__light");
    expect(source).toContain(".brand-mark__dark");
  });
});
```

更新 `src/pages/brandLogo.test.ts` 的资产段：

```ts
const light = readFileSync(resolve(process.cwd(), "public/logo-lockup-light.svg"), "utf8");

it("light lockup is trimmed to its artwork and keeps the official colors", () => {
  expect(light).toContain('viewBox="225 210 1754 278"');
  expect(light).not.toContain("<metadata>");
  expect(light).not.toContain("M0 0L2172 0L2172 724L0 724L0 0Z");
  expect(light).toContain("#042262");
  expect(light).toContain("#0267FE");
  expect(light).toContain("#76A7FD");
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/components/BrandLockup.test.ts src/pages/brandLogo.test.ts`
Expected: FAIL — 组件不存在、SVG 仍有白底与 metadata。

- [ ] **Step 3: 清理浅色 SVG**

在仓库根运行一次：

```bash
python3 - <<'PY'
import re
p = "packages/web/public/logo-lockup-light.svg"
s = open(p).read()
s = re.sub(r"<metadata>.*?</metadata>", "", s, flags=re.S)
s = s.replace('<path fill="white" d="M0 0L2172 0L2172 724L0 724L0 0Z"/>', "")
s = s.replace(
    'width="2172" height="724" viewBox="0 0 2172 724"',
    'width="1754" height="278" viewBox="225 210 1754 278"',
)
open(p, "w").write(s)
PY
```

不要改其他 path 的 fill；`#76A7FD` 必须保留。

- [ ] **Step 4: 实现 `BrandLockup.vue`**

```vue
<script setup lang="ts">
withDefaults(
  defineProps<{
    width: number;
    height: number;
    alt?: string;
  }>(),
  { alt: "QueryJudge" },
);
</script>

<template>
  <span class="brand-mark">
    <img
      class="brand-mark__dark"
      src="/logo-lockup.svg"
      :width="width"
      :height="height"
      :alt="alt"
    >
    <img
      class="brand-mark__light"
      src="/logo-lockup-light.svg"
      :width="width"
      :height="height"
      :alt="alt"
    >
  </span>
</template>

<style scoped>
.brand-mark {
  display: inline-flex;
  align-items: center;
}

.brand-mark img {
  display: block;
}

.brand-mark__light {
  display: none;
}

:global(html:not(.dark)) .brand-mark__light {
  display: block;
}

:global(html:not(.dark)) .brand-mark__dark {
  display: none;
}
</style>
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/BrandLockup.test.ts src/pages/brandLogo.test.ts`
Expected: PASS（页面仍直接引用旧 img，相关断言此时仍应通过；Task 4 再改）。

- [ ] **Step 6: Commit**

```bash
git add packages/web/public/logo-lockup-light.svg packages/web/src/components/BrandLockup.vue packages/web/src/components/BrandLockup.test.ts packages/web/src/pages/brandLogo.test.ts
git commit -m "feat(web): clean light lockup and add theme-aware brand component"
```

---

### Task 4: 全站主题切换、页面接入与测试改造

**Files:**
- Modify: `packages/web/src/ui/tokens.css`（移除 `.dark-surface`）
- Modify: `packages/web/src/ui/theme.css`（移除 `.dark-surface` 与 `.auth-theme-toggle` 全局定位）
- Modify: `packages/web/src/main.ts`
- Modify: `packages/web/index.html`
- Modify: `packages/web/src/components/AppLayout.vue`
- Modify: `packages/web/src/pages/LandingPage.vue`
- Modify: `packages/web/src/pages/LoginPage.vue`
- Modify: `packages/web/src/pages/SetupPage.vue`
- Modify: `packages/web/src/components/AppLayout.theme.test.ts`
- Modify: `packages/web/src/pages/authSetup.test.ts`
- Modify: `packages/web/src/pages/brandLogo.test.ts`
- Modify: `packages/web/src/components/landing/landingTokens.test.ts`
- Create: `packages/web/src/ui/themeScope.test.ts`

**Interfaces:**
- AppLayout / Landing / Login / Setup 使用 `<ThemeToggle />`。
- 5 个品牌位使用 `<BrandLockup :width="…" :height="…" />`。
- AppLayout 不再增删 `html.dark`；主题由 `initTheme()` + `ThemeToggle` 管理。

- [ ] **Step 1: 写失败测试**

新建 `src/ui/themeScope.test.ts`：

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const tokens = read("src/ui/tokens.css");
const theme = read("src/ui/theme.css");
const layout = read("src/components/AppLayout.vue");
const landing = read("src/pages/LandingPage.vue");
const login = read("src/pages/LoginPage.vue");
const setup = read("src/pages/SetupPage.vue");
const index = read("index.html");

describe("global theme scope", () => {
  it("removes every page-level dark-surface", () => {
    for (const source of [tokens, theme, landing, login, setup]) {
      expect(source).not.toContain(".dark-surface");
      expect(source).not.toContain("dark-surface");
    }
  });

  it("keeps the theme on html and off AppLayout lifecycle", () => {
    expect(tokens).toMatch(/html\.dark\s*\{/);
    expect(theme).toContain("html.dark");
    expect(layout).not.toContain('classList.add("dark")');
    expect(layout).not.toContain('classList.remove("dark")');
  });

  it("renders a toggle on every surface", () => {
    for (const source of [layout, landing, login, setup]) {
      expect(source).toContain("ThemeToggle");
    }
  });

  it("uses BrandLockup in all five touchpoints", () => {
    expect(landing).toMatch(/<BrandLockup[^>]*:width="108"[^>]*:height="17"/);
    expect(landing).toMatch(/<BrandLockup[^>]*:width="76"[^>]*:height="12"/);
    expect(login).toMatch(/<BrandLockup[^>]*:width="191"[^>]*:height="30"/);
    expect(setup).toMatch(/<BrandLockup[^>]*:width="108"[^>]*:height="17"/);
    expect(layout).toMatch(/<BrandLockup[^>]*:width="102"[^>]*:height="16"/);
  });

  it("boots the stored theme before first paint", () => {
    expect(index).toContain("qj-theme");
    expect(index).toContain('matchMedia("(prefers-color-scheme: dark)")');
    expect(index).toContain('classList.toggle("dark"');
  });

  it("keeps the auth toggle out of content flow", () => {
    expect(theme).toContain(".auth-theme-toggle");
    expect(theme).toContain("position: fixed");
    expect(login).toContain("padding-top: max(var(--space-8), 56px);");
    expect(setup).toContain("padding-top: max(var(--space-8), 56px);");
  });
});
```

更新现有测试：
- `AppLayout.theme.test.ts`：保留 mount helper；新增 `setTheme` import；把两条旧测试替换为：

```ts
it("does not own the dark class and renders the toggle", async () => {
  setTheme("light");
  const { app } = mountLayout();
  await nextTick();
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  expect(document.querySelector(".theme-toggle")).not.toBeNull();
  app.unmount();
  expect(document.documentElement.classList.contains("dark")).toBe(false);
});
```

- `authSetup.test.ts`：`dark-surface` 断言全部去掉；根节点断言 `not.toContain` / `classList.contains(...) === false`；品牌断言改为 `.brand-mark img`；新增 `.theme-toggle` 存在；token/theme 断言改为 `:root` 浅色 + `html.dark` 深色、无 `.dark-surface`；beforeEach 加 `localStorage.clear(); setTheme("light");`。
- `brandLogo.test.ts`：页面断言改为 `<BrandLockup …/>`；删除页面直接 `img[alt="QueryJudge"]` 断言；删除「浅色 lockup 在浅色主题上线前不得被引用」这条过时测试，改为断言页面使用 BrandLockup；保留 favicon 与深色 lockup 断言。
- `landingTokens.test.ts`：断言 `:global(html.dark) .landing` 里有 faint/grade-0 覆盖；浅色 token `--text-faint: #636C79` / `--grade-0: #6B7280` 在白底 ≥4.5。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/themeScope.test.ts src/components/AppLayout.theme.test.ts src/pages/authSetup.test.ts src/pages/brandLogo.test.ts src/components/landing/landingTokens.test.ts`
Expected: FAIL — 页面仍用 `.dark-surface`、AppLayout 仍增删 class、测试仍断言旧结构。

- [ ] **Step 3: 移除页面级主题作用域**

- `tokens.css`：`html.dark, .dark-surface` → `html.dark`。
- `theme.css`：共享映射与深色阶的 `.dark-surface` 全部移除。
- `LandingPage.vue` / `LoginPage.vue` / `SetupPage.vue`：根节点删掉 `dark-surface`。
- 在 `theme.css` 增加：

```css
.auth-theme-toggle {
  position: fixed;
  top: var(--space-4);
  right: var(--space-4);
  z-index: 20;
}
```

- Login/Setup 的 `.login-page` / `.setup-page` 在 `padding` 后加：
  `padding-top: max(var(--space-8), 56px);`

- [ ] **Step 4: 接入 ThemeToggle、BrandLockup、initTheme**

- `AppLayout.vue`：
  - 删除 `onBeforeUnmount` 与挂载/卸载时的 `classList` 操作；保留 `onMounted` 里的 `ensureLoaded`。
  - header 中 `<img src="/logo-lockup.svg" ...>` → `<BrandLockup :width="102" :height="16" />`。
  - `header-user` 里 token 按钮前加 `<ThemeToggle />`。
  - 导入 `BrandLockup`、`ThemeToggle`。
- `LandingPage.vue`：
  - nav wordmark 与 footer wordmark 改用 `BrandLockup`。
  - `.nav-actions` 末尾加 `<ThemeToggle />`。
  - `.landing` 的深色专用 faint/grade-0 覆盖改为 `:global(html.dark) .landing { ... }`。
- `LoginPage.vue`：
  - 根节点内顶部加 `<ThemeToggle class="auth-theme-toggle" />`。
  - 品牌 img → `<BrandLockup :width="191" :height="30" />`。
- `SetupPage.vue`：
  - 根节点内顶部加 `<ThemeToggle class="auth-theme-toggle" />`。
  - 品牌 img → `<BrandLockup :width="108" :height="17" />`。
- `main.ts`：`import { initTheme } from "./composables/useTheme";`，在 `createApp` 前调用 `initTheme();`。
- `index.html` head 内加：

```html
<script>
  (() => {
    try {
      const stored = localStorage.getItem("qj-theme");
      const systemDark =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches;
      const dark = stored ? stored === "dark" : systemDark;
      document.documentElement.classList.toggle("dark", dark);
    } catch {
      /* storage unavailable: CSS defaults to light */
    }
  })();
</script>
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/themeScope.test.ts src/components/AppLayout.theme.test.ts src/pages/authSetup.test.ts src/pages/brandLogo.test.ts src/components/landing/landingTokens.test.ts`
Expected: PASS.

- [ ] **Step 6: 全量回归**

Run: `cd packages/web && pnpm test`
Expected: 全部通过。

- [ ] **Step 7: Commit**

```bash
git add packages/web/src/ui/tokens.css packages/web/src/ui/theme.css packages/web/src/main.ts packages/web/index.html packages/web/src/components/AppLayout.vue packages/web/src/pages/LandingPage.vue packages/web/src/pages/LoginPage.vue packages/web/src/pages/SetupPage.vue packages/web/src/components/AppLayout.theme.test.ts packages/web/src/pages/authSetup.test.ts packages/web/src/pages/brandLogo.test.ts packages/web/src/components/landing/landingTokens.test.ts packages/web/src/ui/themeScope.test.ts
git commit -m "feat(web): make theme global and add theme-aware branding"
```

---

### Task 5: 实心选中态改用填充蓝

**Files:**
- Modify: `packages/web/src/ui/primitives/AppCheckbox.vue`
- Modify: `packages/web/src/ui/primitives/AppSwitch.vue`
- Modify: `packages/web/src/ui/primitives/AppDatePicker.vue`
- Modify: `packages/web/src/ui/primitives/AppPagination.vue`
- Modify: `packages/web/src/components/landing/FlowConsole.vue`
- Modify: `packages/web/src/ui/theme.css`
- Create: `packages/web/src/ui/themeControls.test.ts`

**Interfaces:**
- 所有实心选中态使用 `--accent-fill` + `--on-accent`；不改变组件对外 props/emit。

- [ ] **Step 1: 写失败测试**

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const checkbox = read("src/ui/primitives/AppCheckbox.vue");
const switchSource = read("src/ui/primitives/AppSwitch.vue");
const datePicker = read("src/ui/primitives/AppDatePicker.vue");
const pagination = read("src/ui/primitives/AppPagination.vue");
const flowConsole = read("src/components/landing/FlowConsole.vue");
const theme = read("src/ui/theme.css");

describe("solid selected controls", () => {
  it("uses the fill token for checkbox and switch", () => {
    expect(checkbox).toContain("--el-checkbox-checked-bg-color: var(--accent-fill)");
    expect(checkbox).toContain("--el-checkbox-checked-input-border-color: var(--accent-fill)");
    expect(checkbox).toContain("--el-checkbox-checked-icon-color: var(--on-accent)");
    expect(switchSource).toContain("--el-switch-on-color: var(--accent-fill)");
  });

  it("uses the fill token for radio, pagination and date picker", () => {
    expect(theme).toContain(".el-radio-button");
    expect(theme).toContain("--el-radio-button-checked-bg-color: var(--accent-fill)");
    expect(theme).toContain("--el-radio-button-checked-text-color: var(--on-accent)");
    expect(theme).toContain(".el-radio__input.is-checked .el-radio__inner");
    expect(theme).toContain(".el-pager li.is-active");
    expect(theme).toContain("--el-datepicker-active-color: var(--accent-fill)");
    expect(pagination).toContain("background: var(--accent-fill)");
    expect(pagination).toContain("color: var(--on-accent)");
    expect(datePicker).toContain("--el-datepicker-active-color: var(--accent-fill)");
  });

  it("uses the fill token for the console pseudo-button", () => {
    expect(flowConsole).toContain("background: var(--accent-fill)");
    expect(flowConsole).toContain("color: var(--on-accent)");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/themeControls.test.ts`
Expected: FAIL — 选中态仍用 `--accent`。

- [ ] **Step 3: 实现**

- `AppCheckbox.vue`：
  - `--el-checkbox-checked-bg-color: var(--accent-fill)`
  - `--el-checkbox-checked-input-border-color: var(--accent-fill)`
  - `--el-checkbox-checked-icon-color: var(--on-accent)`
  - 保留 `--el-checkbox-checked-text-color: var(--text)`。
- `AppSwitch.vue`：`--el-switch-on-color: var(--accent-fill)`。
- `AppDatePicker.vue`：加 `--el-datepicker-active-color: var(--accent-fill);`。
- `AppPagination.vue`：把 `.el-pager li.is-active` 改为：
  `background: var(--accent-fill); color: var(--on-accent); font-weight: 600;`
- `FlowConsole.vue`：`.console-start` 的 `background: var(--accent)` → `var(--accent-fill)`，`color: var(--bg)` → `var(--on-accent)`。
- `theme.css` 加：

```css
.el-radio-button {
  --el-radio-button-checked-bg-color: var(--accent-fill);
  --el-radio-button-checked-border-color: var(--accent-fill);
  --el-radio-button-checked-text-color: var(--on-accent);
}

.el-radio__input.is-checked .el-radio__inner {
  border-color: var(--accent-fill);
  background: var(--accent-fill);
}

.el-checkbox {
  --el-checkbox-checked-bg-color: var(--accent-fill);
  --el-checkbox-checked-input-border-color: var(--accent-fill);
  --el-checkbox-checked-icon-color: var(--on-accent);
}

.el-switch {
  --el-switch-on-color: var(--accent-fill);
}

.el-pager li.is-active {
  background-color: var(--accent-fill);
  color: var(--on-accent);
}

:root,
html.dark,
.el-picker-panel {
  --el-datepicker-active-color: var(--accent-fill);
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/themeControls.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/ui/primitives/AppCheckbox.vue packages/web/src/ui/primitives/AppSwitch.vue packages/web/src/ui/primitives/AppDatePicker.vue packages/web/src/ui/primitives/AppPagination.vue packages/web/src/components/landing/FlowConsole.vue packages/web/src/ui/theme.css packages/web/src/ui/themeControls.test.ts
git commit -m "fix(web): use solid fill for selected controls"
```

---

### Task 6: tint 文字与 grade 语义前景色

**Files:**
- Modify: `packages/web/src/ui/patterns/StatusBadge.vue`
- Modify: `packages/web/src/ui/patterns/ModeCard.vue`
- Modify: `packages/web/src/ui/patterns/GradeScale.vue`
- Modify: `packages/web/src/components/AppLayout.vue`
- Modify: `packages/web/src/pages/LoginPage.vue`
- Modify: `packages/web/src/ui/theme.css`
- Create: `packages/web/src/ui/themeTints.test.ts`

**Interfaces:**
- tint/raised 底上的文字使用 `--accent-on-tint` / `--success-on-tint` / `--warning-on-tint` / `--danger-on-tint` / `--info-on-tint`。
- 选中 grade 色块文字使用 `--on-grade`。

- [ ] **Step 1: 写失败测试**

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const status = read("src/ui/patterns/StatusBadge.vue");
const modeCard = read("src/ui/patterns/ModeCard.vue");
const gradeScale = read("src/ui/patterns/GradeScale.vue");
const layout = read("src/components/AppLayout.vue");
const login = read("src/pages/LoginPage.vue");
const theme = read("src/ui/theme.css");

describe("text on tint", () => {
  it("uses on-tint variants in the base components", () => {
    expect(status).toContain("color: var(--accent-on-tint)");
    expect(status).toContain("color: var(--success-on-tint)");
    expect(status).toContain("color: var(--warning-on-tint)");
    expect(status).toContain("color: var(--danger-on-tint)");
    expect(modeCard).toContain("color: var(--accent-on-tint)");
    expect(layout).toContain("color: var(--accent-on-tint)");
    expect(login).toContain("color: var(--accent-on-tint)");
  });

  it("uses on-grade for selected grade blocks", () => {
    expect(gradeScale).toContain("color: var(--on-grade)");
    expect(login).toContain("color: var(--on-grade)");
  });

  it("maps Element Plus alert/message/tag/select text to on-tint", () => {
    for (const fragment of [
      ".el-alert--success.is-light .el-alert__title",
      "--el-message-text-color: var(--success-on-tint)",
      "--el-tag-text-color: var(--success-on-tint)",
      ".el-select-dropdown__item.is-selected",
      "color: var(--accent-on-tint)",
    ]) {
      expect(theme).toContain(fragment);
    }
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/themeTints.test.ts`
Expected: FAIL — 组件仍用 base 色，theme.css 尚无 tint 映射。

- [ ] **Step 3: 实现**

- `StatusBadge.vue`：accent/success/warning/danger 的 `color` 改为对应 `--*-on-tint`；border 保持 base。
- `ModeCard.vue`：`.mode-card__state { color: var(--accent-on-tint); }`。
- `GradeScale.vue`：`.is-selected .grade-scale__number, .is-selected .grade-scale__label { color: var(--on-grade); }`。
- `LoginPage.vue`：`.brand-scale-cell { color: var(--on-grade); }`；`.setup-link { color: var(--accent-on-tint); }`。
- `AppLayout.vue`：`.demo-banner { color: var(--accent-on-tint); }`。
- `theme.css` 加：

```css
.el-alert--success.is-light .el-alert__title,
.el-alert--success.is-light .el-alert__description { color: var(--success-on-tint); }
.el-alert--warning.is-light .el-alert__title,
.el-alert--warning.is-light .el-alert__description { color: var(--warning-on-tint); }
.el-alert--error.is-light .el-alert__title,
.el-alert--error.is-light .el-alert__description { color: var(--danger-on-tint); }
.el-alert--info.is-light .el-alert__title,
.el-alert--info.is-light .el-alert__description { color: var(--info-on-tint); }

.el-message--success { --el-message-text-color: var(--success-on-tint); }
.el-message--warning { --el-message-text-color: var(--warning-on-tint); }
.el-message--error { --el-message-text-color: var(--danger-on-tint); }
.el-message--info { --el-message-text-color: var(--info-on-tint); }

.el-tag--primary { --el-tag-text-color: var(--accent-on-tint); }
.el-tag--success { --el-tag-text-color: var(--success-on-tint); }
.el-tag--warning { --el-tag-text-color: var(--warning-on-tint); }
.el-tag--danger { --el-tag-text-color: var(--danger-on-tint); }
.el-tag--error { --el-tag-text-color: var(--danger-on-tint); }
.el-tag--info { --el-tag-text-color: var(--info-on-tint); }

.el-select-dropdown__item.is-selected { color: var(--accent-on-tint); }

.el-button--primary.is-text:hover,
.el-button--primary.is-text:active {
  color: var(--accent-on-tint);
}

.el-button.is-link:hover,
.el-button.is-link:active {
  --el-button-hover-link-text-color: var(--accent-on-tint);
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/themeTints.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/ui/patterns/StatusBadge.vue packages/web/src/ui/patterns/ModeCard.vue packages/web/src/ui/patterns/GradeScale.vue packages/web/src/components/AppLayout.vue packages/web/src/pages/LoginPage.vue packages/web/src/ui/theme.css packages/web/src/ui/themeTints.test.ts
git commit -m "fix(web): use on-tint foregrounds for tinted surfaces"
```

---

### Task 7: 清理硬编码颜色、全量回归与目检

**Files:**
- Modify: `packages/web/src/components/RoundCreateWizard.vue`
- Modify: `packages/web/src/pages/ProjectEmptyPage.vue`
- Modify: `packages/web/src/pages/ForbiddenPage.vue`
- Modify: `packages/web/src/pages/LlmConfigsPage.vue`
- Create: `packages/web/src/ui/themeCleanup.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("theme cleanup", () => {
  it("removes legacy hardcoded grays", () => {
    for (const path of [
      "src/components/RoundCreateWizard.vue",
      "src/pages/ProjectEmptyPage.vue",
      "src/pages/ForbiddenPage.vue",
    ]) {
      expect(read(path)).not.toContain("#909399");
    }
  });

  it("derives the wrong-row tint from the danger token", () => {
    const source = read("src/pages/LlmConfigsPage.vue");
    expect(source).not.toContain("rgba(248, 113, 113, 0.12)");
    expect(source).toContain("color-mix(in srgb, var(--danger) 12%, transparent)");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/themeCleanup.test.ts`
Expected: FAIL.

- [ ] **Step 3: 实现**

- `RoundCreateWizard.vue` 两处 `color: #909399;` → `color: var(--text-muted);`。
- `ProjectEmptyPage.vue`、`ForbiddenPage.vue` 同上。
- `LlmConfigsPage.vue` 的 `.wrong-row` background → `color-mix(in srgb, var(--danger) 12%, transparent)`。

- [ ] **Step 4: 跑测试确认通过 + 全量回归 + 构建**

Run: `cd packages/web && pnpm vitest run src/ui/themeCleanup.test.ts`
Expected: PASS.

Run: `cd packages/web && pnpm test`
Expected: 全部通过。

Run: `cd packages/web && pnpm build`
Expected: 构建成功，无新增依赖/chunk 异常。

- [ ] **Step 5: 起预览交用户目检**

Run: `cd packages/web && pnpm dev --host 127.0.0.1`
然后打开 `http://127.0.0.1:5173/`：

- 首次访问系统浅色 → 浅色；切到深色 → 深色；刷新保持。
- Landing nav/footer logo 正确；无白底矩形。
- Login/Setup 右上角 toggle 不压内容；浅色下表单/警告/链接可读。
- 深色 primary 按钮为深蓝底白字；小面积 accent 仍是浅蓝。
- 浅色/深色各检查一次：表格、输入、下拉、弹窗、分页、checkbox/switch、radio/radio-button、日期选择器、grade 选择、alert/message/tag。
- 窄屏（<640px）检查 Landing nav 与 Login/Setup 的 toggle。

**用户确认前不要推送。**

- [ ] **Step 6: Commit**

```bash
git add packages/web/src/components/RoundCreateWizard.vue packages/web/src/pages/ProjectEmptyPage.vue packages/web/src/pages/ForbiddenPage.vue packages/web/src/pages/LlmConfigsPage.vue packages/web/src/ui/themeCleanup.test.ts
git commit -m "chore(web): remove hardcoded theme colors"
```

- [ ] **Step 7: 用户确认后推送**

```bash
git push origin main
```
