# Logo 应用到 Landing 页与产品页 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 QueryJudge Logo（logo.svg）应用到 5 个品牌触点：Landing 导航、Landing 页脚、Login 页、Setup 页、产品头部。

**Architecture:** 各触点用 `<img src="/logo.svg">` 图标 + 保留现有 HTML 文字 wordmark；删除占位元素（Landing 的 `.wordmark::before` 装饰方块、Login 的 "QJ" `.brand-mark`）。测试沿用仓库既有的 source-text 断言风格（readFileSync .vue 源文件 + 字符串/正则断言），新建一个聚合测试文件逐任务累加。

**Tech Stack:** Vue 3 SFC + vitest（happy-dom）；public 目录静态资产（`/logo.svg`，dev/build 均可解析）。

**Spec:** docs/superpowers/specs/2026-12-06-logo-apply-design.md

## Global Constraints

- 全站深色主题（`html.dark` / `.dark-surface`），统一用透明底 `/logo.svg`，不做页内主题切换逻辑
- 图标一律 `alt=""` + `aria-hidden="true"`（装饰性，wordmark 文字承担可访问名）
- 尺寸：Landing 导航 20px、页脚 14px、Login 44px、Setup 28px、AppLayout 头部 24px
- 仅改 `packages/web/`，docs 仅在任务提交中附带

## Review Focus

1. 图标在暗色表面不可见或发白 → 每个任务含 img 尺寸与 src 断言；视觉验证在最终评审用浏览器截图复核
2. Login 页 "QJ" 占位残留（视觉上新旧并存）→ Task 2 含 `.brand-mark` 不存在断言
3. Landing `.wordmark::before` 装饰方块残留（双图标）→ Task 1 含该 CSS 规则不存在断言
4. 图标无尺寸约束被 CSS 挤压变形 → 每个任务断言宽高属性/类样式存在
5. 某个触点漏改（5 处只改了 4 处）→ 每个任务独立断言自己触点，最终测试文件覆盖全部 5 处

---

### Task 1: Landing 导航 + 页脚图标

**Files:**
- Modify: `packages/web/src/pages/LandingPage.vue`（nav `.wordmark` ~line 104；footer `.footer-word` ~line 285；CSS `.wordmark::before` ~line 346）
- Test: `packages/web/src/pages/brandLogo.test.ts`（新建）

**Interfaces:**
- Consumes: `/logo.svg`（已存在于 public）
- Produces: 测试文件 `brandLogo.test.ts`（Task 2-4 向其追加各自测试，断言风格一致）

- [ ] **Step 1: 写失败测试**

新建 `brandLogo.test.ts`，风格对齐 `src/landing-nav.test.ts`（readFileSync + expect）：

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const landing = readFileSync(resolve(process.cwd(), "src/pages/LandingPage.vue"), "utf8");

describe("brand logo on landing", () => {
  it("shows the logo icon in the nav wordmark", () => {
    expect(landing).toMatch(/<span class="wordmark">\s*<img[^>]*src="\/logo\.svg"[^>]*width="20"/);
    expect(landing).toMatch(/<img[^>]*alt=""[^>]*aria-hidden="true"[^>]*\/?>/);
  });

  it("removes the decorative square from the nav wordmark", () => {
    expect(landing).not.toMatch(/\.wordmark::before/);
  });

  it("shows a 14px logo icon in the footer wordmark", () => {
    expect(landing).toMatch(/footer-word[\s\S]{0,200}?src="\/logo\.svg"[\s\S]{0,100}?14/);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web vitest run src/pages/brandLogo.test.ts`
Expected: FAIL（3 个断言均不满足）

- [ ] **Step 3: 实现**

LandingPage.vue：nav `.wordmark` 内文字前插入 `<img src="/logo.svg" width="20" height="20" alt="" aria-hidden="true" class="wordmark-logo">`；删除 `.wordmark::before` CSS 规则（保留 `.wordmark` 其余样式）；footer `.footer-word` 同样前置 14×14 图标并加 `gap`/`align-items` 样式。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter web vitest run src/pages/brandLogo.test.ts`
Expected: PASS（3/3）

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/pages/LandingPage.vue packages/web/src/pages/brandLogo.test.ts docs/superpowers/plans docs/superpowers/specs
git commit -m "feat(web): apply logo icon to landing nav and footer wordmarks"
```

### Task 2: Login 页图标替换 "QJ" 占位

**Files:**
- Modify: `packages/web/src/pages/LoginPage.vue`（`.brand-lockup` ~line 83-90；CSS `.brand-mark` ~line 195-208）
- Test: `packages/web/src/pages/brandLogo.test.ts`（追加 describe）

**Interfaces:**
- Consumes: Task 1 的 `brandLogo.test.ts`（追加断言，不新建文件）

- [ ] **Step 1: 追加失败测试**

```ts
const login = readFileSync(resolve(process.cwd(), "src/pages/LoginPage.vue"), "utf8");

describe("brand logo on login page", () => {
  it("shows a 44px logo icon in the brand lockup", () => {
    expect(login).toMatch(/brand-lockup[\s\S]{0,200}?<img[^>]*src="\/logo\.svg"[^>]*width="44"/);
  });

  it("removes the QJ placeholder badge", () => {
    expect(login).not.toMatch(/class="brand-mark"/);
    expect(login).not.toMatch(/>QJ</);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web vitest run src/pages/brandLogo.test.ts`
Expected: FAIL（login 两个断言失败，landing 仍通过）

- [ ] **Step 3: 实现**

LoginPage.vue：删除 `.brand-mark` 的 `<span>` 与对应 CSS 规则，替换为 `<img src="/logo.svg" width="44" height="44" alt="" aria-hidden="true" class="brand-mark-logo">`。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter web vitest run src/pages/brandLogo.test.ts`
Expected: PASS（全部）

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/pages/LoginPage.vue packages/web/src/pages/brandLogo.test.ts
git commit -m "feat(web): replace QJ placeholder with logo icon on login page"
```

### Task 3: Setup 页图标

**Files:**
- Modify: `packages/web/src/pages/SetupPage.vue`（`.setup-brand` ~line 79-81；CSS `.brand-wordmark` ~line 178）
- Test: `packages/web/src/pages/brandLogo.test.ts`（追加 describe）

**Interfaces:**
- Consumes: Task 1 的 `brandLogo.test.ts`

- [ ] **Step 1: 追加失败测试**

```ts
const setup = readFileSync(resolve(process.cwd(), "src/pages/SetupPage.vue"), "utf8");

describe("brand logo on setup page", () => {
  it("shows a 28px logo icon next to the wordmark", () => {
    expect(setup).toMatch(/brand-wordmark[\s\S]{0,200}?src="\/logo\.svg"[\s\S]{0,100}?28/);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web vitest run src/pages/brandLogo.test.ts`
Expected: FAIL（setup 断言失败，其余通过）

- [ ] **Step 3: 实现**

SetupPage.vue：`.setup-brand` 内 wordmark 前/旁加 28×28 图标（同 alt/aria 约定），`.setup-brand` 补 flex 对齐样式。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter web vitest run src/pages/brandLogo.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/pages/SetupPage.vue packages/web/src/pages/brandLogo.test.ts
git commit -m "feat(web): add logo icon to setup page brand"
```

### Task 4: 产品头部 AppLayout 图标

**Files:**
- Modify: `packages/web/src/components/AppLayout.vue`（`.app-brand` ~line 66；CSS ~line 140）
- Test: `packages/web/src/pages/brandLogo.test.ts`（追加 describe）

**Interfaces:**
- Consumes: Task 1 的 `brandLogo.test.ts`

- [ ] **Step 1: 追加失败测试**

```ts
const layout = readFileSync(resolve(process.cwd(), "src/components/AppLayout.vue"), "utf8");

describe("brand logo in app header", () => {
  it("shows a 24px logo icon in the app brand", () => {
    expect(layout).toMatch(/app-brand[\s\S]{0,200}?src="\/logo\.svg"[\s\S]{0,100}?24/);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter web vitest run src/pages/brandLogo.test.ts`
Expected: FAIL（header 断言失败，其余通过）

- [ ] **Step 3: 实现**

AppLayout.vue：`.app-brand` 内 `{{ t("layout.brand") }}` 前加 24×24 图标（同 alt/aria 约定），`.app-brand` 补 `display:flex; align-items:center; gap:8px`。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm --filter web vitest run src/pages/brandLogo.test.ts`
Expected: PASS

- [ ] **Step 5: 全量测试**

Run: `pnpm --filter web test`
Expected: 全部通过（原 402 + 新增 7 个断言所在文件）

- [ ] **Step 6: Commit**

```bash
git add packages/web/src/components/AppLayout.vue packages/web/src/pages/brandLogo.test.ts
git commit -m "feat(web): add logo icon to app header brand"
```
