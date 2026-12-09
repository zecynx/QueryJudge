# QueryJudge 工作台响应式 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让所有非 Landing 页面在 375–1440 宽度可用：外壳抽屉导航、页面容器、表格卡片化、流体弹窗、任务页移动端闭环，并把规范整理成姐妹项目可复制的 `docs/ui/qj-ui-spec.md`。

**Architecture:** 先在 `src/ui` 与 `src/composables` 建立共享响应式层（断点、`useMediaQuery`、布局 token、`DataTable` 卡片模式、`AppDialog` 流体宽度），再按「外壳 → 共享模式 → 任务页 → 列表/报表 → 管理/配置 → 认证」分批接入。所有页面只使用 640/960/1280 三档边界；页面级不新增私有断点。

**Tech Stack:** Vue 3 + TypeScript、Element Plus 2.10、Vitest + happy-dom、scoped CSS、CSS custom properties、`window.matchMedia`。

**Spec:** `docs/superpowers/specs/2026-12-09-workbench-responsive-design.md`

## Global Constraints

- 工作台（非 Landing）只允许 `max-width: 639px / 959px / 1279px` 三档；不得新增其他数值。`prefers-reduced-motion`、`pointer: coarse` 等功能性查询不受限。
- 支持范围从 375px 起；任何页面不得出现 `document.documentElement.scrollWidth > clientWidth`。
- 容器宽度只使用 `--content-narrow: 860px`、`--content-default: 1120px`、`--content-wide: 1280px`、`--content-form: 440px`。
- 页面内边距由 `.app-main { padding: var(--page-pad); }` 提供；`--page-pad` 为 24px，`<960` 为 16px，`<640` 为 12px。
- 触摸目标：主操作与图标按钮 ≥40px；正文 ≥12px。
- 不新增运行时依赖；不改后端、API、路由路径、i18n key 结构。
- 新增/改动的共享行为只放在 `src/ui` 或 `src/composables`；本轮强制所有 `el-dialog` 调用点迁移到 `AppDialog`，但复杂表格（InvalidationQueue、JudgmentDrilldown、LlmConfigs 校准明细、Rounds 之外的原始 `el-table`）允许保留 Element Plus，只需加滚动容器或手机卡片。
- 桌面 ≥1280 的视觉与信息架构不变；只允许抽公共 class。
- Landing（`pages/LandingPage.vue`、`components/landing/**`）不改，断点契约测试排除。
- 所有测试在 `packages/web` 下运行；每个任务结束跑对应测试并提交。
- 最终门槛：`pnpm --filter web test` 全绿、`pnpm --filter web build` 成功、四档视觉走查完成。

## Review Focus

1. **DataTable 自定义 cell 插槽在卡片模式下仍可用**：状态标签、进度条、操作按钮必须正常渲染；点操作按钮不得触发行点击。由 Task 7 的 DataTable 测试钉死。
2. **AppDialog 迁移不丢生命周期**：`@closed`（如 Members 关闭后清空密码、RoundCreateWizard 关闭后刷新）、`destroy-on-close`、`before-close`、`close-on-click-modal` 必须保持。由 Task 4 与各迁移任务的现有页面测试钉死。
3. **平板 640–959 的固定列已禁用**：表格不能出现空白固定区、双滚动条或覆盖内容的列。由 Task 7 的 `isCompact` 绑定与源码断言钉死。
4. **抽屉导航的关闭与焦点**：路由变化、点菜单、Esc、切到 ≥960 都要关闭；关闭后焦点回汉堡按钮；不得与桌面侧栏产生重复导航节点。由 Task 3 外壳测试钉死。
5. **375px 的不可断内容**：Token、URL、产品 ID、日期范围选择器、长中文标题不得撑破页面。由 Task 7 卡片换行、Task 16/17 的 `overflow-wrap` 断言与最终视觉走查钉死。

---

## File Structure

**新增**

- `packages/web/src/ui/breakpoints.ts` — 三档断点常量与媒体查询字符串，唯一来源。
- `packages/web/src/composables/useMediaQuery.ts` — 响应式 `matchMedia` 组合式函数与 `useIsPhone/useIsCompact/useIsLaptop`。
- `packages/web/src/ui/layout.css` — `.qj-page`、`.qj-page--*`、`.qj-metric-grid`、`.qj-scroll-x` 等布局基元。
- `packages/web/src/test/viewport.ts` — 测试用 `matchMedia` mock。
- `packages/web/src/components/invalidation.ts` — 失效队列的 `Snapshot` / `InvalidationItem` 类型。
- `packages/web/src/components/InvalidationCompare.vue` — 失效队列的当前/历史快照对比块（桌面展开与手机卡片共用）。
- `docs/ui/qj-ui-spec.md` — 可复制的 QJ UI 规范活文档。

**修改（共享层）**

- `packages/web/src/ui/tokens.css`、`packages/web/src/main.ts`
- `packages/web/src/components/AppLayout.vue`
- `packages/web/src/ui/patterns/PageHeader.vue`、`SectionHeader.vue`、`FilterBar.vue`、`TaskShell.vue`、`EmptyState.vue`、`ErrorState.vue`、`DataTable.vue`
- `packages/web/src/ui/primitives/AppDialog.vue`
- `packages/web/src/ui/patterns/GradeScale.vue`、`QueryProductCard.vue`
- `packages/web/src/components/GradingPanel.vue`

**修改（页面与业务组件）**

- 页面：`DashboardPage.vue`、`RoundsPage.vue`、`RoundDetailPage.vue`、`RatingPage.vue`、`ArbitrationPage.vue`、`ExamPage.vue`、`MyRecordsPage.vue`、`QueriesPage.vue`、`QuerySetsPage.vue`、`GoldenBankPage.vue`、`PerformancePage.vue`、`SearchSourcesPage.vue`、`LlmConfigsPage.vue`、`MembersPage.vue`、`ProjectManagementPage.vue`、`ApiTokensPage.vue`、`LoginPage.vue`、`SetupPage.vue`、`ForbiddenPage.vue`、`ProjectEmptyPage.vue`
- 组件：`RoundCreateWizard.vue`、`QuerySetWizardDialog.vue`、`QueryImportDialog.vue`、`QcPanel.vue`、`RoundReport.vue`、`RoundCompare.vue`、`RoutingReportCard.vue`、`InvalidationQueue.vue`、`JudgmentDrilldown.vue`

**不改**

- `LandingPage.vue`、`components/landing/**`、`RoundRedirectPage.vue`、后端与 `packages/core`。

### Task 1: 断点常量与 `useMediaQuery`

**Files:**
- Create: `packages/web/src/ui/breakpoints.ts`
- Create: `packages/web/src/composables/useMediaQuery.ts`
- Create: `packages/web/src/test/viewport.ts`
- Test: `packages/web/src/composables/useMediaQuery.test.ts`

**Interfaces:**
- Produces:
  - `BREAKPOINT = { phoneMax: 639, tabletMax: 959, laptopMax: 1279 } as const`
  - `MEDIA_QUERY = { phone: "(max-width: 639px)", compact: "(max-width: 959px)", laptop: "(max-width: 1279px)" } as const`
  - `useMediaQuery(query: string): Ref<boolean>`
  - `useIsPhone(): Ref<boolean>`、`useIsCompact(): Ref<boolean>`、`useIsLaptop(): Ref<boolean>`
  - 测试工具 `mockViewport(width: number): { set(width: number): void; listenerCount(): number }` 与 `restoreViewport(): void`。`mockViewport(375)` 命中 phone+compact+laptop，`mockViewport(768)` 命中 compact+laptop，`mockViewport(1024)` 只命中 laptop，`mockViewport(1440)` 全不命中；`restoreViewport()` 恢复模块加载时捕获的原始 `matchMedia` 并清空监听。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/composables/useMediaQuery.test.ts
import { effectScope } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEDIA_QUERY } from "../ui/breakpoints";
import { mockViewport, restoreViewport } from "../test/viewport";
import { useIsPhone, useMediaQuery } from "./useMediaQuery";

afterEach(() => { vi.restoreAllMocks(); restoreViewport(); });

describe("breakpoint contract", () => {
  it("exposes exactly the three workbench queries", () => {
    expect(MEDIA_QUERY).toEqual({
      phone: "(max-width: 639px)",
      compact: "(max-width: 959px)",
      laptop: "(max-width: 1279px)",
    });
  });
});

describe("useMediaQuery", () => {
  it("reads the initial match and updates on change", () => {
    const viewport = mockViewport(375);
    const scope = effectScope();
    const matches = scope.run(() => useIsPhone())!;
    expect(matches.value).toBe(true);
    viewport.set(1440);
    expect(matches.value).toBe(false);
    scope.stop();
  });

  it("removes the change listener on scope dispose", () => {
    const viewport = mockViewport(768);
    const scope = effectScope();
    scope.run(() => useMediaQuery(MEDIA_QUERY.compact));
    scope.stop();
    expect(viewport.listenerCount()).toBe(0);
  });

  it("stays false when matchMedia is unavailable", () => {
    Object.defineProperty(window, "matchMedia", { configurable: true, value: undefined });
    const scope = effectScope();
    expect(scope.run(() => useIsPhone())!.value).toBe(false);
    scope.stop();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/composables/useMediaQuery.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

`breakpoints.ts` 只导出上述两个常量。`useMediaQuery.ts`：

```ts
export function useMediaQuery(query: string): Ref<boolean> {
  const matches = ref(false);
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return matches;
  const mql = window.matchMedia(query);
  matches.value = mql.matches;
  const onChange = (event: MediaQueryListEvent) => { matches.value = event.matches; };
  mql.addEventListener("change", onChange);
  onScopeDispose(() => mql.removeEventListener("change", onChange));
  return matches;
}
```

`useIsPhone/useIsCompact/useIsLaptop` 分别使用 `MEDIA_QUERY.phone/compact/laptop`。`test/viewport.ts` 提供可切档、可计监听数的 mock，并同步更新 `window.matchMedia`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/composables/useMediaQuery.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/ui/breakpoints.ts packages/web/src/composables/useMediaQuery.ts packages/web/src/test/viewport.ts packages/web/src/composables/useMediaQuery.test.ts
git commit -m "feat(web): add responsive breakpoint primitives"
```

### Task 2: 布局 token、`.qj-page` 与断点契约测试

**Files:**
- Modify: `packages/web/src/ui/tokens.css`
- Create: `packages/web/src/ui/layout.css`
- Modify: `packages/web/src/main.ts`
- Test: `packages/web/src/ui/responsiveContract.test.ts`

**Interfaces:**
- Produces CSS tokens: `--content-narrow/default/wide/form`、`--shell-aside/compact/header/header-phone`、`--page-pad`、`--tap-min`、`--tap-primary`。
- Produces classes: `.qj-page`、`.qj-page--narrow`、`.qj-page--wide`、`.qj-page--form`、`.qj-metric-grid`、`.qj-scroll-x`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/ui/responsiveContract.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const ALLOWED = new Set([639, 959, 1279]);

describe("responsive tokens", () => {
  it("defines the container, shell, padding and tap tokens", () => {
    const tokens = read("src/ui/tokens.css");
    for (const line of [
      "--content-narrow: 860px",
      "--content-default: 1120px",
      "--content-wide: 1280px",
      "--content-form: 440px",
      "--shell-aside: 220px",
      "--shell-aside-compact: 184px",
      "--shell-header: 56px",
      "--shell-header-phone: 48px",
      "--page-pad: 24px",
      "--tap-min: 36px",
      "--tap-primary: 40px",
    ]) expect(tokens).toContain(line);
    expect(tokens).toMatch(/@media \(max-width: 959px\)[\s\S]*?--page-pad: 16px/);
    expect(tokens).toMatch(/@media \(max-width: 639px\)[\s\S]*?--page-pad: 12px/);
  });

  it("defines the page shell primitives", () => {
    const layout = read("src/ui/layout.css");
    expect(layout).toContain(".qj-page {");
    expect(layout).toMatch(/\.qj-page--narrow\s*\{\s*max-width:\s*var\(--content-narrow\);/);
    expect(layout).toMatch(/\.qj-page--wide\s*\{\s*max-width:\s*var\(--content-wide\);/);
    expect(layout).toMatch(/\.qj-page--form\s*\{\s*max-width:\s*var\(--content-form\);/);
    expect(layout).toContain("minmax(min(100%, 150px), 1fr)");
    expect(layout).toContain("@media (pointer: coarse)");
    expect(layout).toContain(".qj-page .el-button--primary");
  });

  it("imports layout.css between tokens and theme", () => {
    const main = read("src/main.ts");
    expect(main.indexOf("./ui/tokens.css")).toBeLessThan(main.indexOf("./ui/layout.css"));
    expect(main.indexOf("./ui/layout.css")).toBeLessThan(main.indexOf("./ui/theme.css"));
  });

  it("uses only the allowed breakpoints in the foundation files", () => {
    for (const file of ["src/ui/tokens.css", "src/ui/layout.css"]) {
      const source = read(file);
      for (const match of source.matchAll(/@media \(max-width:\s*(\d+)px\)/g)) {
        expect(ALLOWED.has(Number(match[1])), `${file}: ${match[1]}px`).toBe(true);
      }
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/responsiveContract.test.ts`
Expected: FAIL，token 与 layout.css 不存在。

- [ ] **Step 3: 实现**

- 在 `tokens.css` 的 `:root` 内加 token；在文件末尾加两条 `:root` 媒体覆盖（959 → 16px，639 → 12px）。
- `layout.css` 写入 spec §7.3 的 `.qj-page` 与变体、`.qj-metric-grid`（`repeat(auto-fit, minmax(min(100%, 150px), 1fr))`）、`.qj-scroll-x { overflow-x: auto; min-width: 0; }`，以及 639 下 `.qj-page { gap: var(--space-4); }`。再加 `@media (pointer: coarse) { .qj-page .el-button--primary { min-height: var(--tap-primary); } }`（只抬高主操作，不抬表格内小按钮）。
- `main.ts` 在 tokens 与 theme 之间导入 layout.css。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/responsiveContract.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/ui/tokens.css packages/web/src/ui/layout.css packages/web/src/main.ts packages/web/src/ui/responsiveContract.test.ts
git commit -m "feat(web): add responsive layout tokens and page shell"
```

### Task 3: AppLayout 抽屉导航与顶栏阶梯

**Files:**
- Modify: `packages/web/src/components/AppLayout.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`（仅新增 `layout.openNav`、`layout.closeNav`、`layout.userMenu`）
- Test: `packages/web/src/components/AppLayout.responsive.test.ts`
- Test: `packages/web/src/components/AppLayout.theme.test.ts`（保持通过，不改断言）

**Interfaces:**
- Consumes: `useIsCompact()`、`MEDIA_QUERY`、`--page-pad`、`--shell-*`。
- Produces: 汉堡按钮 `.nav-toggle`（`aria-expanded`/`aria-controls`）、抽屉 `.app-nav-drawer__inner`、头像菜单 `.user-menu`；桌面侧栏 `.app-aside`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/components/AppLayout.responsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPinia } from "pinia";
import { createApp, nextTick, reactive, type Component } from "vue";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockViewport, restoreViewport } from "../test/viewport";

const mocks = vi.hoisted(() => ({
  route: null as null | { path: string; fullPath: string; params: Record<string, string>; query: Record<string, string> },
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("../api/client", () => ({ api: vi.fn().mockResolvedValue({ projects: [], demo: false }), ApiError: class extends Error {} }));
vi.mock("vue-router", () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));

import { i18n } from "../i18n";
import AppLayout from "./AppLayout.vue";

const route = reactive({ path: "/projects/p1", fullPath: "/projects/p1", params: { id: "p1" }, query: {} });
mocks.route = route;

function mount() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(AppLayout as Component);
  app.use(createPinia()); app.use(i18n); app.use(ElementPlus);
  app.component("router-view", { template: "<div />" });
  app.mount(el);
  return { app, el };
}

afterEach(() => { document.body.innerHTML = ""; restoreViewport(); });

describe("AppLayout responsive shell", () => {
  it("opens and closes the drawer from the hamburger", async () => {
    const viewport = mockViewport(768);
    const { app } = mount();
    await nextTick();
    const toggle = document.querySelector<HTMLElement>(".nav-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".app-nav-drawer__inner")).not.toBeNull();
    route.fullPath = "/members";
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    viewport.set(1440);
    await nextTick();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    app.unmount();
  });

  it("does not render the drawer on desktop", async () => {
    mockViewport(1440);
    const { app } = mount();
    await nextTick();
    expect(document.querySelector(".app-nav-drawer__inner")).toBeNull();
    app.unmount();
  });
});
```

同时在同一文件加源码断言：

```ts
it("defines the shell breakpoints in source", () => {
  const source = readFileSync(resolve(process.cwd(), "src/components/AppLayout.vue"), "utf8");
  expect(source).toContain("--shell-aside-compact");
  expect(source).toMatch(/@media \(max-width: 959px\)[\s\S]*?\.app-aside\s*\{[^}]*display:\s*none/s);
  expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?grid-template-areas/s);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/components/AppLayout.responsive.test.ts`
Expected: FAIL，`.nav-toggle` 不存在。

- [ ] **Step 3: 实现**

- 移除 `el-aside width="220px"` 与 `el-header height="56px"` 的 prop；宽高改由 CSS 变量控制。
- 模板结构改为三个 header 子块：`.header-main`（汉堡 + 品牌）、`.header-project`、`.header-user`；汉堡默认 `display:none`。
- 新增 `isCompact = useIsCompact()`、`navOpen = ref(false)`、`watch(route.fullPath)` 与 `watch(isCompact)` 关闭抽屉。
- 抽屉仅在 `isCompact` 时 `v-if` 渲染，含品牌、分组菜单、当前用户与退出；菜单 `@select` 关闭；`aria-label` 使用新增 i18n key。
- 顶栏阶梯按 spec §8.1：`<1279` 侧栏 184px、隐藏邮箱；`<959` 隐藏侧栏、显示汉堡/头像菜单、隐藏 Token 与退出按钮、新建按钮只留图标；`<639` 顶栏两行（`grid-template-areas`），项目切换第二行全宽。
- `.app-main { padding: var(--page-pad); }`；demo banner 负边距改 `calc(-1 * var(--page-pad))`。
- 头像菜单 `el-dropdown`：身份信息、API Token、退出；`onUserCommand` 分别 `router.push("/settings/tokens")` 与 `onLogout()`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/AppLayout.responsive.test.ts src/components/AppLayout.theme.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/components/AppLayout.vue packages/web/src/locales/zh-CN.ts packages/web/src/components/AppLayout.responsive.test.ts
git commit -m "feat(web): add responsive app shell with nav drawer"
```

### Task 4: AppDialog 流体宽度、`header` 插槽与透传

**Files:**
- Modify: `packages/web/src/ui/primitives/AppDialog.vue`
- Test: `packages/web/src/ui/primitives/appDialogResponsive.test.ts`

**Interfaces:**
- Consumes: `useIsPhone()`。
- Produces props：`modelValue`、`title?`、`width?`（默认 `"560px"`）、`closeOnClickModal?`、`top?`；slot：`default`、`footer`、`header`；事件：`update:modelValue`、`close`；其余 attrs/listeners 透传给 `ElDialog`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/ui/primitives/appDialogResponsive.test.ts
import { createApp, h, nextTick } from "vue";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockViewport, restoreViewport } from "../../test/viewport";
import AppDialog from "./AppDialog.vue";

function mountDialog(update = vi.fn()) {
  const el = document.createElement("div"); document.body.appendChild(el);
  const app = createApp({ render: () => h(AppDialog, { modelValue: true, title: "T", width: "680px", "onUpdate:modelValue": update }, {
    default: () => h("p", "Body"),
    header: () => h("span", { class: "custom-head" }, "Head"),
    footer: () => h("span", "Foot"),
  }) });
  app.use(ElementPlus); app.mount(el);
  return { app, el };
}

afterEach(() => { document.body.innerHTML = ""; restoreViewport(); });

describe("AppDialog responsive", () => {
  it("uses a near-full-screen width on phones and the header slot", async () => {
    mockViewport(375);
    const { app } = mountDialog();
    await nextTick();
    const dialog = document.querySelector<HTMLElement>(".el-dialog")!;
    expect(dialog.className).toContain("app-dialog--phone");
    expect(dialog.getAttribute("style")).toContain("calc(100vw - 16px)");
    expect(document.querySelector(".custom-head")).not.toBeNull();
    expect(document.querySelector(".el-dialog__title")).toBeNull();
    app.unmount();
  });

  it("caps the configured width on desktop", async () => {
    mockViewport(1440);
    const { app } = mountDialog();
    await nextTick();
    expect(document.querySelector(".el-dialog")!.getAttribute("style")).toContain("min(680px, calc(100vw - 32px))");
    app.unmount();
  });

  it("re-emits close as update:modelValue(false)", async () => {
    mockViewport(1440);
    const update = vi.fn();
    const { app } = mountDialog(update);
    await nextTick();
    document.querySelector<HTMLElement>(".el-dialog__headerbtn")!.click();
    await nextTick();
    expect(update).toHaveBeenCalledWith(false);
    app.unmount();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/primitives/appDialogResponsive.test.ts`
Expected: FAIL，宽度与 header slot 未实现。

- [ ] **Step 3: 实现**

- `defineOptions({ inheritAttrs: false })`；`v-bind="$attrs"` 传给 `el-dialog`。
- `const isPhone = useIsPhone()`；`dialogWidth = computed(() => isPhone.value ? "calc(100vw - 16px)" : \`min(${props.width}, calc(100vw - 32px))\`)`。
- `dialogTop = computed(() => isPhone.value ? "8px" : (props.top ?? "15vh"))`。
- `#header` 插槽：`<slot name="header"><span class="el-dialog__title">{{ title }}</span></slot>`。
- `@close` 处理：emit `update:modelValue(false)` 与 `close`；不要覆盖父级 `@closed`（它在 `$attrs` 里透传）。
- 手机样式：`.app-dialog--phone { --el-dialog-margin-top: 8px; }`；`:deep(.el-dialog__body) { max-height: calc(100dvh - 160px); overflow-y: auto; }`；`--el-dialog-width` 由 `width` prop 控制。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/primitives/appDialogResponsive.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/ui/primitives/AppDialog.vue packages/web/src/ui/primitives/appDialogResponsive.test.ts
git commit -m "feat(web): make AppDialog fluid and add header slot"
```

### Task 5: PageHeader、SectionHeader、FilterBar

**Files:**
- Modify: `packages/web/src/ui/patterns/PageHeader.vue`
- Modify: `packages/web/src/ui/patterns/SectionHeader.vue`
- Modify: `packages/web/src/ui/patterns/FilterBar.vue`
- Test: `packages/web/src/ui/patterns/patternsResponsive.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces：`<640` 页头/区块头纵向、操作换行；筛选字段全宽；FilterBar 断点从 960 改为 959。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/ui/patterns/patternsResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("page pattern responsiveness", () => {
  it("stacks the page header below 640px", () => {
    const source = read("src/ui/patterns/PageHeader.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.page-header\s*\{[^}]*flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.page-header__actions\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(source).toContain("font-size: 18px");
  });

  it("stacks the section header below 640px", () => {
    const source = read("src/ui/patterns/SectionHeader.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.section-header\s*\{[^}]*flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.section-header__actions\s*\{[^}]*flex-wrap:\s*wrap/s);
  });

  it("uses 959px and makes filter fields full width below 640px", () => {
    const source = read("src/ui/patterns/FilterBar.vue");
    expect(source).toContain("@media (max-width: 959px)");
    expect(source).not.toContain("@media (max-width: 960px)");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.filter-bar__fields[\s\S]*?flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?width:\s*100%/s);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/patterns/patternsResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `PageHeader`：加 639 块，`.page-header { flex-direction: column; }`、`.page-header__actions { flex-wrap: wrap; width: 100%; }`、`.page-header__actions > * { max-width: 100%; }`、`.page-header__title { font-size: 18px; }`。
- `SectionHeader`：加 639 块，纵向 + 操作换行 + 全宽。
- `FilterBar`：960 → 959；加 639 块：`.filter-bar__fields { flex-direction: column; align-items: stretch; }`，`:deep(.el-select/.el-input/.el-date-editor)` 宽度 100%、`max-width: none`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/patterns/patternsResponsive.test.ts src/ui/patterns/dataPatterns.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/ui/patterns/PageHeader.vue packages/web/src/ui/patterns/SectionHeader.vue packages/web/src/ui/patterns/FilterBar.vue packages/web/src/ui/patterns/patternsResponsive.test.ts
git commit -m "feat(web): make page and filter headers responsive"
```

### Task 6: TaskShell、EmptyState、ErrorState

**Files:**
- Modify: `packages/web/src/ui/patterns/TaskShell.vue`
- Modify: `packages/web/src/ui/patterns/EmptyState.vue`
- Modify: `packages/web/src/ui/patterns/ErrorState.vue`
- Test: `packages/web/src/ui/patterns/stateResponsive.test.ts`

**Interfaces:**
- Produces：`<640` 任务壳头部纵向、空态描述/操作全宽、错态纵向。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/ui/patterns/stateResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("state pattern responsiveness", () => {
  it("stacks the task shell header", () => {
    const source = read("src/ui/patterns/TaskShell.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.task-shell__header\s*\{[^}]*flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.task-shell__status\s*\{[^}]*flex-wrap:\s*wrap/s);
  });
  it("stacks the empty state", () => {
    const source = read("src/ui/patterns/EmptyState.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.empty-state\s*\{[^}]*padding:/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.empty-state__description\s*\{[^}]*max-width:\s*100%/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.empty-state__actions\s*\{[^}]*width:\s*100%/s);
  });
  it("stacks the error state", () => {
    const source = read("src/ui/patterns/ErrorState.vue");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.error-state\s*\{[^}]*flex-direction:\s*column/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.error-state__retry\s*\{[^}]*width:\s*100%/s);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/patterns/stateResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `TaskShell`：639 块，头部纵向、状态换行、`header-extra` 宽度 100%。
- `EmptyState`：639 块，`padding: var(--space-6) var(--space-4)`，描述 `max-width: 100%`，操作区 `width: 100%` 且子按钮 `flex: 1 1 100%`。
- `ErrorState`：639 块，纵向、重试按钮全宽。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/patterns/stateResponsive.test.ts src/ui/patterns/taskPatterns.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/ui/patterns/TaskShell.vue packages/web/src/ui/patterns/EmptyState.vue packages/web/src/ui/patterns/ErrorState.vue packages/web/src/ui/patterns/stateResponsive.test.ts
git commit -m "feat(web): make task and state patterns responsive"
```

### Task 7: DataTable 卡片模式与固定列禁用

**Files:**
- Modify: `packages/web/src/ui/patterns/DataTable.vue`
- Test: `packages/web/src/ui/patterns/dataTableResponsive.test.ts`

**Interfaces:**
- Consumes: `useIsPhone()`、`useIsCompact()`。
- Produces `DataColumn.mobile?: { primary?: boolean; order?: number; hidden?: boolean; action?: boolean }`。
- Behavior: `<640` 渲染 `.data-table__cards`（不渲染 `el-table`）；`<960` 所有 `fixed` 传 `false`；操作列为 `mobile.action ?? fixed === "right"`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/ui/patterns/dataTableResponsive.test.ts
import { createApp, h, nextTick } from "vue";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockViewport, restoreViewport } from "../../test/viewport";
import DataTable from "./DataTable.vue";

const columns = [
  { key: "status", label: "状态", width: 100, mobile: { hidden: true } },
  { key: "query", label: "查询", minWidth: 200, mobile: { primary: true } },
  { key: "grade", label: "等级", width: 80, mobile: { order: 10 } },
  { key: "time", label: "时间", width: 160, mobile: { order: 20 } },
  { key: "detail", label: "操作", width: 100, mobile: { action: true } },
];
const rows = [{ status: "ok", query: "无线耳机", grade: 3, time: "2026-12-09" }];

function mount(onRowClick = vi.fn()) {
  const el = document.createElement("div"); document.body.appendChild(el);
  const app = createApp({ render: () => h(DataTable, {
    columns, rows, rowKey: "query", onRowClick,
  }, {
    "cell-grade": ({ value }: { value: unknown }) => h("strong", { class: "grade-cell" }, String(value)),
    "cell-detail": () => h("button", { class: "detail-btn" }, "详情"),
  }) });
  app.use(ElementPlus); app.mount(el);
  return { app, el, onRowClick };
}

afterEach(() => { document.body.innerHTML = ""; restoreViewport(); });

describe("DataTable responsive", () => {
  it("renders cards on phones with title, ordered fields, action slot and hidden columns", async () => {
    mockViewport(375);
    const { app, onRowClick } = mount();
    await nextTick();
    expect(document.querySelector(".data-table__cards")).not.toBeNull();
    expect(document.querySelector(".el-table")).toBeNull();
    expect(document.querySelector(".data-table__card-title")!.textContent).toContain("无线耳机");
    expect(document.querySelector(".data-table__card")!.textContent).not.toContain("状态");
    expect(document.querySelector(".data-table__card-actions .detail-btn")).not.toBeNull();
    document.querySelector<HTMLElement>(".detail-btn")!.click();
    expect(onRowClick).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>(".data-table__card")!.click();
    expect(onRowClick).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it("keeps the table on desktop", async () => {
    mockViewport(1440);
    const { app } = mount();
    await nextTick();
    expect(document.querySelector(".data-table__cards")).toBeNull();
    expect(document.querySelector(".el-table")).not.toBeNull();
    app.unmount();
  });

  it("shows the empty text in card mode", async () => {
    mockViewport(375);
    const el = document.createElement("div"); document.body.appendChild(el);
    const app = createApp(DataTable, { columns, rows: [], emptyText: "暂无记录" });
    app.use(ElementPlus); app.mount(el);
    await nextTick();
    expect(document.querySelector(".data-table__empty")!.textContent).toContain("暂无记录");
    app.unmount();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/patterns/dataTableResponsive.test.ts`
Expected: FAIL，卡片不存在。

- [ ] **Step 3: 实现**

- 扩展 `DataColumn` 类型并加入 `DataColumnMobile`。
- `isPhone = useIsPhone()`、`isCompact = useIsCompact()`。
- `visibleColumns` 过滤 `mobile.hidden`；`titleColumn` = `mobile.primary` 或第一个可见列；`bodyColumns` 按 `mobile.order ?? Infinity` 稳定排序（未设置 order 保持声明顺序）；`actionColumns` = `mobile.action ?? fixed === "right"`。
- 卡片模板如 spec §10.1：标题、`dl` 字段、底部操作区；操作区 `@click.stop`；卡片 `@click` 触发 `emit("rowClick", row)`；空数据 `.data-table__empty`；loading 遮罩保留。
- `el-table` 的 `:fixed="isCompact ? false : column.fixed"`。
- 卡片样式：卡片 1px 边框、`background: var(--surface)`、字段 label 11px `--text-faint`、值 13px、标题值 14px/600、`overflow-wrap: anywhere`、操作区上边框 + 换行。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/patterns/dataTableResponsive.test.ts src/ui/patterns/dataPatterns.test.ts src/ui/patterns/taskPatterns.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/ui/patterns/DataTable.vue packages/web/src/ui/patterns/dataTableResponsive.test.ts
git commit -m "feat(web): add card mode to DataTable"
```

### Task 8: 任务页（Rating / Arbitration / Exam）

**Files:**
- Modify: `packages/web/src/pages/RatingPage.vue`
- Modify: `packages/web/src/pages/ArbitrationPage.vue`
- Modify: `packages/web/src/pages/ExamPage.vue`
- Modify: `packages/web/src/ui/patterns/GradeScale.vue`
- Modify: `packages/web/src/ui/patterns/QueryProductCard.vue`
- Modify: `packages/web/src/components/GradingPanel.vue`
- Test: `packages/web/src/pages/taskPagesResponsive.test.ts`

**Interfaces:**
- Consumes: `.qj-page--narrow`、`useMediaQuery` 或纯 CSS。
- Produces：评分 4→2（959）→1（639）；商品卡 639 堆叠；提交区 639 粘性全宽。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/taskPagesResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("task pages responsive contract", () => {
  it.each(["RatingPage.vue", "ArbitrationPage.vue", "ExamPage.vue"])("%s uses the narrow page shell", (file) => {
    const source = read(`src/pages/${file}`);
    expect(source).toContain("qj-page qj-page--narrow");
    expect(source).not.toMatch(/max-width:\s*860px/);
  });
  it("stacks the grade scale at 639 and the product card image", () => {
    const grade = read("src/ui/patterns/GradeScale.vue");
    expect(grade).toContain("@media (max-width: 639px)");
    expect(grade).not.toContain("@media (max-width: 599px)");
    const card = read("src/ui/patterns/QueryProductCard.vue");
    expect(card).toContain("@media (max-width: 639px)");
    expect(card).toMatch(/max-height:\s*240px/);
  });
  it("sticks and stretches the submit row on phones", () => {
    for (const file of ["src/components/GradingPanel.vue", "src/pages/ArbitrationPage.vue"]) {
      const source = read(file);
      expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?position:\s*sticky/s);
      expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?width:\s*100%/s);
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/taskPagesResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 三个页面根节点改 `class="xxx-page qj-page qj-page--narrow"`，删除本地 `display:flex/flex-direction/gap/max-width/margin`。
- `GradeScale`：959 保持 2 列；599 → 639；1 列。
- `QueryProductCard`：599 → 639；图片容器 `max-height: 240px`，`object-fit: contain`。
- `GradingPanel`：639 块 `.submit-row { position: sticky; bottom: 0; z-index: 2; background: var(--bg); border-top: 1px solid var(--line); padding: var(--space-3) 0 max(var(--space-2), env(safe-area-inset-bottom)); margin-top: var(--space-4); }`；`.submit-button { width: 100%; min-width: 0; }`。
- `ArbitrationPage`：720 → 639；判定网格单列；提交区同上（复用页面 `.submit-row`）。
- `ExamPage`：599 → 639；面板 padding 16；分数 32px；开始按钮全宽。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/taskPagesResponsive.test.ts src/ui/patterns/taskPatterns.test.ts src/pages/examPage.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/RatingPage.vue packages/web/src/pages/ArbitrationPage.vue packages/web/src/pages/ExamPage.vue packages/web/src/ui/patterns/GradeScale.vue packages/web/src/ui/patterns/QueryProductCard.vue packages/web/src/components/GradingPanel.vue packages/web/src/pages/taskPagesResponsive.test.ts
git commit -m "feat(web): make rating, arbitration and exam mobile-ready"
```

### Task 9: Dashboard

**Files:**
- Modify: `packages/web/src/pages/DashboardPage.vue`
- Test: `packages/web/src/pages/dashboardResponsive.test.ts`

**Interfaces:**
- Consumes: `.qj-page`。
- Produces：`<960` 焦点卡与轮次行堆叠；指标/入口网格 `min()` 防撑破。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/dashboardResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/DashboardPage.vue"), "utf8");

describe("Dashboard responsive", () => {
  it("uses the page shell and allowed breakpoint", () => {
    expect(source).toContain("dashboard-page qj-page");
    expect(source).not.toContain("max-width: 1120px");
    expect(source).toContain("@media (max-width: 959px)");
    expect(source).not.toContain("@media (max-width: 960px)");
  });
  it("prevents grid overflow on narrow screens", () => {
    expect(source).toContain("minmax(min(100%, 170px), 1fr)");
    expect(source).toContain("minmax(min(100%, 150px), 1fr)");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/dashboardResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 根节点加 `.qj-page`，删除本地 flex/gap/max-width/margin。
- 960 → 959；焦点卡头部与轮次行堆叠保持。
- 两处 `minmax(170px, 1fr)` / `minmax(150px, 1fr)` 改为 `minmax(min(100%, …), 1fr)`。
- `.focus-card__name` 的 `white-space: nowrap` 在 639 改为允许两行（`white-space: normal;`），避免长轮次名被截断。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/dashboardResponsive.test.ts src/pages/dashboard.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/DashboardPage.vue packages/web/src/pages/dashboardResponsive.test.ts
git commit -m "feat(web): make dashboard responsive"
```

### Task 10: Rounds（迁移到 DataTable）

**Files:**
- Modify: `packages/web/src/pages/RoundsPage.vue`
- Test: `packages/web/src/pages/roundsResponsive.test.ts`

**Interfaces:**
- Consumes: `DataTable`、`AppTag/StatusBadge`、`AppProgress`、`.qj-page`。
- Produces：轮次列表使用 `DataTable`，手机卡片可点进详情。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/roundsResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/RoundsPage.vue"), "utf8");

describe("Rounds responsive", () => {
  it("uses DataTable and the page shell", () => {
    expect(source).toContain("rounds-page qj-page");
    expect(source).toContain("<DataTable");
    expect(source).not.toContain("<el-table");
    expect(source).not.toContain("max-width: 1120px");
  });
  it("declares mobile card metadata for the round columns", () => {
    expect(source).toMatch(/key:\s*"name"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(source).toMatch(/key:\s*"status"[\s\S]*?mobile:\s*\{\s*order:\s*10/);
    expect(source).toMatch(/key:\s*"progress"[\s\S]*?mobile:\s*\{\s*order:\s*20/);
    expect(source).toMatch(/key:\s*"createdAt"[\s\S]*?mobile:\s*\{\s*order:\s*30/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/roundsResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 根节点加 `.qj-page`（当前无容器上限）。
- 用 `DataTable` 替换 `el-card` + `el-table`：`columns` 保留 `name/status/progress/createdAt` 四列；`status` 用 `#cell-status` 渲染 `StatusBadge`（现有 statusType/statusLabel）；`progress` 用 `#cell-progress` 渲染 `AppProgress`；`row-key="id"`；`@row-click="onRowClick"` 调 `openRound(row as Round)`。
- 加 `mobile` 元数据（name primary、status 10、progress 20、createdAt 30）。
- 加载/错误/空态沿用 `DataTable` 的 `loading`/`emptyText` 与 `ErrorState`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/roundsResponsive.test.ts src/router.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/RoundsPage.vue packages/web/src/pages/roundsResponsive.test.ts
git commit -m "feat(web): move rounds list to DataTable for mobile cards"
```

### Task 11: RoundDetail 与子面板

**Files:**
- Modify: `packages/web/src/pages/RoundDetailPage.vue`
- Modify: `packages/web/src/components/QcPanel.vue`
- Modify: `packages/web/src/components/RoundReport.vue`
- Modify: `packages/web/src/components/RoundCompare.vue`
- Modify: `packages/web/src/components/RoutingReportCard.vue`
- Test: `packages/web/src/pages/roundDetailResponsive.test.ts`
- Test: `packages/web/src/pages/roundDetail.test.ts`（保持通过）

**Interfaces:**
- Consumes: `.qj-page--wide`、`AppDialog`、`DataTable.mobile`。
- Produces：Hero 堆叠、fetch meta 换行、Qc resample 弹窗流体、Compare 操作列手机底部、指标网格 `min()`。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/roundDetailResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("RoundDetail responsive", () => {
  it("uses the wide page shell and 959 breakpoint", () => {
    const page = read("src/pages/RoundDetailPage.vue");
    expect(page).toContain("round-detail-page qj-page qj-page--wide");
    expect(page).not.toContain("max-width: 1280px");
    expect(page).toContain("@media (max-width: 959px)");
    expect(page).not.toContain("@media (max-width: 960px)");
    expect(page).toContain("<AppDialog");
  });
  it("wraps fetch metadata and uses min() metric grids", () => {
    const page = read("src/pages/RoundDetailPage.vue");
    expect(page).toMatch(/\.fetch-meta\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(page).toContain("minmax(min(100%, 150px), 1fr)");
  });
  it("makes panel grids and compare actions responsive", () => {
    for (const file of ["QcPanel.vue", "RoundReport.vue", "RoundCompare.vue", "RoutingReportCard.vue"]) {
      const source = read(`src/components/${file}`);
      expect(source).toContain("minmax(min(100%");
    }
    const compare = read("src/components/RoundCompare.vue");
    expect(compare).toMatch(/key:\s*"actions"[\s\S]*?mobile:\s*\{\s*action:\s*true/);
    expect(compare).toMatch(/@media \(max-width: 639px\)/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/roundDetailResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `RoundDetailPage`：根节点 `.qj-page .qj-page--wide`；960 → 959；`.fetch-meta { flex-wrap: wrap; }`；fallback `el-dialog 480` → `AppDialog`；KPI 网格 `minmax(min(100%, 150px), 1fr)`；639 下 hero 百分比/状态计数允许换行。4 个 `AppTabs` 依赖 Element Plus 自带的 nav 横向滚动，本轮不改 API，639 视觉走查确认可点。
- `QcPanel`：指标网格 `min()`；639 下 `.qc-entry { flex-wrap: wrap; }`；resample 弹窗改 `AppDialog`（若已是则确认）。
- `RoundReport`：指标 `min()`；639 下 controls 纵向、`.report-select` 100%。
- `RoundCompare`：overall `minmax(min(100%, 220px), 1fr)`；639 下 `.compare-select` 100%；`actions` 列加 `mobile: { action: true }`。
- `RoutingReportCard`：指标 `min()`；639 下 `.routing-vote-list { flex-wrap: wrap; }`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/roundDetailResponsive.test.ts src/pages/roundDetail.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/RoundDetailPage.vue packages/web/src/components/QcPanel.vue packages/web/src/components/RoundReport.vue packages/web/src/components/RoundCompare.vue packages/web/src/components/RoutingReportCard.vue packages/web/src/pages/roundDetailResponsive.test.ts
git commit -m "feat(web): make round detail and panels responsive"
```

### Task 12: Queries 与 QueryImportDialog

**Files:**
- Modify: `packages/web/src/pages/QueriesPage.vue`
- Modify: `packages/web/src/components/QueryImportDialog.vue`
- Test: `packages/web/src/pages/queriesResponsive.test.ts`
- Test: `packages/web/src/pages/queryMigration.test.ts`（保持通过）

**Interfaces:**
- Consumes: `.qj-page`、`AppDialog`、`DataTable.mobile`。
- Produces：查询表手机卡片；导入弹窗流体、摘要单列。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/queriesResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("Queries responsive", () => {
  it("uses the default page shell and mobile column metadata", () => {
    const page = read("src/pages/QueriesPage.vue");
    expect(page).toContain("queries-page qj-page");
    expect(page).not.toContain("max-width: 1120px");
    expect(page).toMatch(/key:\s*"text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(page).toMatch(/key:\s*"createdAt"[\s\S]*?mobile:\s*\{\s*order:\s*40/);
  });
  it("moves the import dialog to AppDialog and stacks its summary", () => {
    const dialog = read("src/components/QueryImportDialog.vue");
    expect(dialog).toContain("<AppDialog");
    expect(dialog).not.toContain("<el-dialog");
    expect(dialog).toMatch(/@media \(max-width: 639px\)[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/queriesResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `QueriesPage` 根节点加 `.qj-page`；页头 3 个操作由 PageHeader 自动换行。
- `queryColumns` 加 mobile 元数据：`text` primary；`category` 10；`queryType` 20；`frequency` 30；`createdAt` 40。
- `QueryImportDialog`：`el-dialog 560` → `AppDialog width="560px"`；`@closed` 等保持透传；639 下结果摘要 `repeat(3)` → 单列，文件行换行，预览表外层 `.qj-scroll-x`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/queriesResponsive.test.ts src/pages/queryMigration.test.ts src/pages/queryResults.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/QueriesPage.vue packages/web/src/components/QueryImportDialog.vue packages/web/src/pages/queriesResponsive.test.ts
git commit -m "feat(web): make queries and import dialog responsive"
```

### Task 13: QuerySets 与 QuerySetWizardDialog

**Files:**
- Modify: `packages/web/src/pages/QuerySetsPage.vue`
- Modify: `packages/web/src/components/QuerySetWizardDialog.vue`
- Test: `packages/web/src/pages/querySetsResponsive.test.ts`

**Interfaces:**
- Consumes: `.qj-page`、`AppDialog`、`DataTable.mobile`。
- Produces：规格/表单单列（959）、成员表卡片、向导近全屏、配额浮层不溢出。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/querySetsResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("QuerySets responsive", () => {
  it("uses the page shell and 959 form breakpoint", () => {
    const page = read("src/pages/QuerySetsPage.vue");
    expect(page).toContain("query-sets-page qj-page");
    expect(page).toContain("@media (max-width: 959px)");
    expect(page).not.toContain("@media (max-width: 760px)");
    expect(page).toMatch(/key:\s*"name"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(page).toMatch(/key:\s*"text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
  });
  it("moves the wizard to AppDialog and caps the quota popover", () => {
    const wizard = read("src/components/QuerySetWizardDialog.vue");
    expect(wizard).toContain("<AppDialog");
    expect(wizard).not.toContain("<el-dialog");
    expect(wizard).toContain("@media (max-width: 639px)");
    expect(wizard).toMatch(/width:\s*min\(320px,\s*calc\(100vw - 48px\)\)/);
    expect(wizard).not.toContain("@media (max-width: 640px)");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/querySetsResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `QuerySetsPage` 根节点加 `.qj-page`；760 → 959（spec 网格单列）。
- 列表列 mobile：name primary、method 10、member_count 20、referenced_rounds 30、created_at 40；成员列 mobile：text primary、stratum 10、inclusion_prob 20。
- `QuerySetWizardDialog`：`el-dialog 680` → `AppDialog width="680px"`；640 → 639；步骤头允许换行；meta grid 单列；配额浮层 `width: min(320px, calc(100vw - 48px))`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/querySetsResponsive.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/QuerySetsPage.vue packages/web/src/components/QuerySetWizardDialog.vue packages/web/src/pages/querySetsResponsive.test.ts
git commit -m "feat(web): make query sets and sampling wizard responsive"
```

### Task 14: MyRecords

**Files:**
- Modify: `packages/web/src/pages/MyRecordsPage.vue`
- Test: `packages/web/src/pages/myRecordsResponsive.test.ts`
- Test: `packages/web/src/pages/performanceRecords.test.ts`（保持通过）

**Interfaces:**
- Consumes: `.qj-page`、`DataTable.mobile`。
- Produces：状态筛选全宽、卡片顺序「查询 → 商品 → 状态 → 等级/来源 → 理由 → 时间」。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/myRecordsResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/MyRecordsPage.vue"), "utf8");

describe("MyRecords responsive", () => {
  it("uses the page shell and full-width status filter", () => {
    expect(source).toContain("my-records-page qj-page");
    expect(source).not.toContain("max-width: 1120px");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.status-filter\s*\{[^}]*width:\s*100%/s);
  });
  it("orders the mobile card fields", () => {
    expect(source).toMatch(/key:\s*"query_text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(source).toMatch(/key:\s*"product_title"[\s\S]*?mobile:\s*\{\s*order:\s*10/);
    expect(source).toMatch(/key:\s*"status"[\s\S]*?mobile:\s*\{\s*order:\s*20/);
    expect(source).toMatch(/key:\s*"grade"[\s\S]*?mobile:\s*\{\s*order:\s*30/);
    expect(source).toMatch(/key:\s*"source"[\s\S]*?mobile:\s*\{\s*order:\s*40/);
    expect(source).toMatch(/key:\s*"reason"[\s\S]*?mobile:\s*\{\s*order:\s*50/);
    expect(source).toMatch(/key:\s*"submitted_at"[\s\S]*?mobile:\s*\{\s*order:\s*60/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/myRecordsResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 根节点加 `.qj-page`；删除 `max-width: 1120px`。
- 639 块 `.status-filter { width: 100%; }`。
- 给 7 列加 mobile 元数据（状态用 tag 插槽，顺序如上）；`status` 与 `query_text` 的 `fixed: "left"` 保留，DataTable 会在 <960 自动禁用。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/myRecordsResponsive.test.ts src/pages/performanceRecords.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/MyRecordsPage.vue packages/web/src/pages/myRecordsResponsive.test.ts
git commit -m "feat(web): make my records responsive"
```

### Task 15: Performance

**Files:**
- Modify: `packages/web/src/pages/PerformancePage.vue`
- Test: `packages/web/src/pages/performanceResponsive.test.ts`
- Test: `packages/web/src/pages/performanceRecords.test.ts`（保持通过）

**Interfaces:**
- Consumes: `.qj-page`、`DataTable.mobile`。
- Produces：筛选全宽；四个报表手机卡片字段顺序明确。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/performanceResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/PerformancePage.vue"), "utf8");

describe("Performance responsive", () => {
  it("uses the page shell and full-width filters", () => {
    expect(source).toContain("performance-page qj-page");
    expect(source).not.toContain("max-width: 1120px");
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.date-range[\s\S]*?max-width:\s*100%/s);
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.round-select[\s\S]*?width:\s*100%/s);
  });
  it("orders the judgment card fields with query first", () => {
    expect(source).toMatch(/key:\s*"query_text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(source).toMatch(/key:\s*"product_title"[\s\S]*?mobile:\s*\{\s*order:\s*10/);
    expect(source).toMatch(/key:\s*"grade"[\s\S]*?mobile:\s*\{\s*order:\s*20/);
    expect(source).toMatch(/key:\s*"source"[\s\S]*?mobile:\s*\{\s*order:\s*30/);
    expect(source).toMatch(/key:\s*"reason"[\s\S]*?mobile:\s*\{\s*order:\s*40/);
    expect(source).toMatch(/key:\s*"created_at"[\s\S]*?mobile:\s*\{\s*order:\s*50/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/performanceResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 根节点加 `.qj-page`；删除 `max-width: 1120px`。
- 639 块：`.date-range { max-width: 100%; }`、`.round-select { width: 100%; }`、`.judgments-filter { width: 100%; }`。
- 四组列加 mobile 元数据：
  - raters：`name` primary；`completed` 10；`daily_avg` 20；`agreement_rate` 30；`overturned_rate` 40；`resample_overturned_rate` 50；`golden_accuracy` 60。
  - arbitrators：`name` primary；`arbitrated` 10；`upheld_rate` 20。
  - llm_judges：`name` primary；`model` 10；`judged` 20；`overturned_rate` 30；`final_agreement_rate` 40。
  - judgments：`query_text` primary；`product_title` 10；`grade` 20；`source` 30；`reason` 40；`created_at` 50；`judge_name` 60；`round_name` 70。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/performanceResponsive.test.ts src/pages/performanceRecords.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/PerformancePage.vue packages/web/src/pages/performanceResponsive.test.ts
git commit -m "feat(web): make performance reports responsive"
```

### Task 16: GoldenBank 与 SearchSources

**Files:**
- Modify: `packages/web/src/pages/GoldenBankPage.vue`
- Modify: `packages/web/src/pages/SearchSourcesPage.vue`
- Test: `packages/web/src/pages/assetPagesResponsive.test.ts`
- Test: `packages/web/src/pages/assetPages.test.ts`（保持通过）

**Interfaces:**
- Consumes: `.qj-page`、`AppDialog`、`DataTable.mobile`。
- Produces：黄金题/搜索源手机卡片；搜索源表单 959 单列；长 endpoint 换行。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/assetPagesResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("asset pages responsive", () => {
  it("makes golden bank cards and dialogs fluid", () => {
    const page = read("src/pages/GoldenBankPage.vue");
    expect(page).toContain("golden-bank-page qj-page");
    expect(page).toMatch(/key:\s*"query_text"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(page).not.toContain("<el-dialog");
    expect(page).toContain("<AppDialog");
  });
  it("makes search sources cards, single-column form and wrapping endpoints", () => {
    const page = read("src/pages/SearchSourcesPage.vue");
    expect(page).toContain("search-sources-page qj-page");
    expect(page).not.toContain("@media (max-width: 760px)");
    expect(page).toContain("@media (max-width: 959px)");
    expect(page).not.toContain("<el-dialog");
    expect(page).toContain("<AppDialog");
    expect(page).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/assetPagesResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `GoldenBankPage`：根节点 `.qj-page`；两个 520 弹窗 → `AppDialog`；列 mobile：query_text primary、productTitle 10、grade 20、rationale 30、use_count 40、status 50、created_at 60；理由/属性 `overflow-wrap: anywhere`。
- `SearchSourcesPage`：根节点 `.qj-page`；680 弹窗 → `AppDialog`；760 → 959；`.auth-row` 单列；639 下 `.test-row` 换行、endpoint `overflow-wrap: anywhere`；列 mobile：name primary、type 10、endpoint 20、auth 30、updated_at 40。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/assetPagesResponsive.test.ts src/pages/assetPages.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/GoldenBankPage.vue packages/web/src/pages/SearchSourcesPage.vue packages/web/src/pages/assetPagesResponsive.test.ts
git commit -m "feat(web): make golden bank and search sources responsive"
```

### Task 17: Members、Projects、ApiTokens

**Files:**
- Modify: `packages/web/src/pages/MembersPage.vue`
- Modify: `packages/web/src/pages/ProjectManagementPage.vue`
- Modify: `packages/web/src/pages/ApiTokensPage.vue`
- Test: `packages/web/src/pages/adminPagesResponsive.test.ts`
- Test: `packages/web/src/pages/membersProjects.test.ts`、`packages/web/src/pages/apiTokens.test.ts`（保持通过）

**Interfaces:**
- Consumes: `.qj-page`、`AppDialog`、`DataTable.mobile`。
- Produces：三个管理页手机卡片、弹窗流体、Token 明文可断行。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/adminPagesResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("admin pages responsive", () => {
  it("moves dialogs and adds mobile metadata", () => {
    for (const file of ["MembersPage.vue", "ProjectManagementPage.vue", "ApiTokensPage.vue"]) {
      const source = read(`src/pages/${file}`);
      expect(source).toContain("qj-page");
      expect(source).toContain("<AppDialog");
      expect(source).not.toContain("<el-dialog");
      expect(source).toContain("mobile:");
    }
  });
  it("uses 959 for the token guide and wraps secrets", () => {
    const tokens = read("src/pages/ApiTokensPage.vue");
    expect(tokens).not.toContain("@media (max-width: 1100px)");
    expect(tokens).toContain("@media (max-width: 959px)");
    expect(tokens).toMatch(/overflow-wrap:\s*anywhere/);
  });
  it("marks project actions as mobile actions", () => {
    const projects = read("src/pages/ProjectManagementPage.vue");
    expect(projects).toMatch(/key:\s*"actions"[\s\S]*?mobile:\s*\{\s*action:\s*true/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/adminPagesResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `MembersPage`：根节点 `.qj-page`；440 弹窗 → `AppDialog`；列 mobile：name primary、email 10、roles 20、status 30、createdAt 40；actions fixed right。
- `ProjectManagementPage`：根节点 `.qj-page`；420 弹窗 → `AppDialog`；列 mobile：name primary、createdAt 10；`actions` 加 `mobile: { action: true }`。
- `ApiTokensPage`：根节点 `.qj-page`；440/520 弹窗 → `AppDialog`；1100 → 959；列 mobile：name primary、prefix 10、status 20、createdAt 30、lastUsedAt 40；Token 明文/代码块保持 `overflow-wrap: anywhere`。
- 三个页面的弹窗表单在 639 下字段宽度 100%，不保留固定列；ApiTokens 的 guide 代码块允许横向滚动或断行。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/adminPagesResponsive.test.ts src/pages/membersProjects.test.ts src/pages/apiTokens.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/MembersPage.vue packages/web/src/pages/ProjectManagementPage.vue packages/web/src/pages/ApiTokensPage.vue packages/web/src/pages/adminPagesResponsive.test.ts
git commit -m "feat(web): make members, projects and tokens responsive"
```

### Task 18: LlmConfigs 与校准弹窗

**Files:**
- Modify: `packages/web/src/pages/LlmConfigsPage.vue`
- Test: `packages/web/src/pages/llmConfigsResponsive.test.ts`
- Test: `packages/web/src/pages/llmRoster.test.ts`（保持通过）

**Interfaces:**
- Consumes: `.qj-page--wide`、`AppDialog`、`useIsPhone()`、`DataTable.mobile`。
- Produces：roster `<960` 单列；指标 2 列；三个弹窗近全屏；校准明细表横向滚动、描述单列。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/llmConfigsResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/pages/LlmConfigsPage.vue"), "utf8");

describe("LlmConfigs responsive", () => {
  it("uses the wide shell, one-column roster and 639 metric breakpoint", () => {
    expect(source).toContain("llm-configs-page qj-page qj-page--wide");
    expect(source).not.toContain("max-width: 1180px");
    expect(source).toMatch(/@media \(max-width: 959px\)[\s\S]*?\.roster-grid[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
    expect(source).not.toContain("@media (max-width: 720px)");
    expect(source).toContain("@media (max-width: 639px)");
  });
  it("moves dialogs to AppDialog and makes the calibration detail responsive", () => {
    expect(source).not.toContain("<el-dialog");
    expect(source).toContain("<AppDialog");
    expect(source).toContain("useIsPhone");
    expect(source).toMatch(/key:\s*"config_name"[\s\S]*?mobile:\s*\{\s*primary:\s*true/);
    expect(source).toMatch(/key:\s*"detail"[\s\S]*?mobile:\s*\{\s*action:\s*true/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/llmConfigsResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 根节点 `.qj-page .qj-page--wide`；删除 `max-width: 1180px`。
- 959 块 `.roster-grid { grid-template-columns: minmax(0, 1fr); }`；720 → 639（卡片头纵向、指标 3→2）。
- 三个 `el-dialog`（680/560/860）→ `AppDialog`；校准明细 860 在手机上近全屏。
- `useIsPhone()` 控制 `el-descriptions :column="isPhone ? 1 : 3"`。
- 校准表列 mobile：config_name primary、model 10、accuracy 20、kappa 30、ece 40、gate 50、status 60、created_at 70；`detail` 加 `mobile: { action: true }`。
- 弹窗内所有表包 `.qj-scroll-x`；639 下 per-grade 表与明细表可横向滚动。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/llmConfigsResponsive.test.ts src/pages/llmRoster.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/LlmConfigsPage.vue packages/web/src/pages/llmConfigsResponsive.test.ts
git commit -m "feat(web): make llm configs and calibration responsive"
```

### Task 19: InvalidationQueue 与 JudgmentDrilldown

**Files:**
- Create: `packages/web/src/components/invalidation.ts`（`Snapshot` 与 `InvalidationItem` 类型）
- Create: `packages/web/src/components/InvalidationCompare.vue`
- Modify: `packages/web/src/components/InvalidationQueue.vue`
- Modify: `packages/web/src/components/JudgmentDrilldown.vue`
- Test: `packages/web/src/components/invalidationResponsive.test.ts`
- Test: `packages/web/src/components/InvalidationQueue.test.ts`、`packages/web/src/components/JudgmentDrilldown.test.ts`（保持通过）

**Interfaces:**
- Consumes: `useIsPhone()`、`AppCheckbox`、`AppDialog`、`AppDialog` 的 `header` 插槽。
- Produces：失效队列 `<640` 卡片（复选、查询/商品、原等级、变更字段、展开对比）；`InvalidationCompare` props `{ item: InvalidationItem }`；判定钻取全屏弹窗、表格横向滚动。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/components/invalidationResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("invalidation and drilldown responsive", () => {
  it("renders mobile cards for the invalidation queue", () => {
    const queue = read("src/components/InvalidationQueue.vue");
    expect(queue).toContain("useIsPhone");
    expect(queue).toContain('class="queue-cards"');
    expect(queue).toContain("@media (max-width: 639px)");
    expect(queue).toContain("InvalidationCompare");
  });
  it("uses AppDialog with a header slot for the drilldown", () => {
    const drill = read("src/components/JudgmentDrilldown.vue");
    expect(drill).toContain("<AppDialog");
    expect(drill).not.toContain("<el-dialog");
    expect(drill).toContain('<template #header>');
    expect(drill).toMatch(/@media \(max-width: 639px\)[\s\S]*?overflow-x:\s*auto/s);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/components/invalidationResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 新建 `invalidation.ts` 导出 `Snapshot` 与 `InvalidationItem`；`InvalidationQueue` 删除本地同名 interface 并改为 import，`InvalidationCompare` 也从这里取类型。
- 抽出 `InvalidationCompare.vue`：把现有 `.compare-grid` 两段模板（有历史/无历史）与 `COMPARE_FIELDS`、`snapshotValue`、`isChanged` 一并迁入，props 为 `{ item: InvalidationItem }`，保留原 class；桌面展开行与手机卡片共用。`InvalidationQueue` 保留 `FIELD_LABEL_KEYS` + `fieldLabel` 供变更字段标签使用。
- `InvalidationQueue`：`isPhone = useIsPhone()`；`selected` 继续存 item；新增 `toggleItem(item, checked)` 与 `isSelected(item)`；`expanded = ref<string[]>([])` + `toggleExpanded(pairId)`。
  - `<640` 渲染 `.queue-cards`：每张卡含 `AppCheckbox`、查询文本、product_id、prev grade、变更字段 `AppTag`、展开按钮与 `InvalidationCompare`。
  - 桌面保留 `el-table`；`v-if="isPhone"` / `v-else` 二选一，避免重复焦点。
  - `.queue-actions` 在 639 下换行、按钮全宽；选中计数保留。
- `JudgmentDrilldown`：`el-dialog` → `AppDialog width="84%" top="4vh"`，`#header` 保留标题 + `AppSelect`；639 下 header 换行、round select 全宽；`drill-body` 内的两层表包 `.qj-scroll-x`，`overflow-x: auto`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/invalidationResponsive.test.ts src/components/InvalidationQueue.test.ts src/components/JudgmentDrilldown.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/components/InvalidationCompare.vue packages/web/src/components/InvalidationQueue.vue packages/web/src/components/JudgmentDrilldown.vue packages/web/src/components/invalidationResponsive.test.ts
git commit -m "feat(web): make invalidation queue and drilldown responsive"
```

### Task 20: RoundCreateWizard

**Files:**
- Modify: `packages/web/src/components/RoundCreateWizard.vue`
- Test: `packages/web/src/components/roundWizardResponsive.test.ts`
- Test: `packages/web/src/components/RoundCreateWizard.test.ts`（保持通过）

**Interfaces:**
- Consumes: `AppDialog`、`useIsPhone()`。
- Produces：向导手机近全屏、模式卡单列、描述单列、文件行换行。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/components/roundWizardResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const source = readFileSync(resolve(process.cwd(), "src/components/RoundCreateWizard.vue"), "utf8");

describe("RoundCreateWizard responsive", () => {
  it("uses AppDialog and a phone breakpoint", () => {
    expect(source).toContain("<AppDialog");
    expect(source).not.toContain("<el-dialog");
    expect(source).toContain("@media (max-width: 639px)");
  });
  it("stacks the mode grid and descriptions", () => {
    expect(source).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.mode-grid[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
    expect(source).toContain("useIsPhone");
    expect(source).toMatch(/:column="isPhone \? 1 : 2"/);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/components/roundWizardResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `el-dialog 640` → `AppDialog width="640px"`；保留 `@closed="emit('created')"`（透传）与 `:close-on-click-modal="false"`。
- `useIsPhone()`；`el-descriptions :column="isPhone ? 1 : 2"`。
- 639 块：`.mode-grid` 单列；`.file-row` / `.sample-row` 换行；`el-steps` 字号 12px 且 `overflow-x: auto`；`.wizard-note` 允许换行；radio group 允许换行。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/components/roundWizardResponsive.test.ts src/components/RoundCreateWizard.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/components/RoundCreateWizard.vue packages/web/src/components/roundWizardResponsive.test.ts
git commit -m "feat(web): make round creation wizard mobile-ready"
```

### Task 21: 认证与杂项

**Files:**
- Modify: `packages/web/src/pages/LoginPage.vue`
- Modify: `packages/web/src/pages/SetupPage.vue`
- Modify: `packages/web/src/pages/ForbiddenPage.vue`
- Modify: `packages/web/src/pages/ProjectEmptyPage.vue`
- Modify: `packages/web/src/ui/theme.css`（仅 auth theme toggle 的 639 安全位置）
- Test: `packages/web/src/pages/authResponsive.test.ts`
- Test: `packages/web/src/pages/authSetup.test.ts`（保持通过）

**Interfaces:**
- Consumes: `.qj-page--narrow` / `.qj-page--form` 或 auth 自有容器。
- Produces：Login 在 959 收双栏；Setup 639 padding 24（`var(--space-6)`）；结果/空态图缩小；主题按钮不遮挡。

- [ ] **Step 1: 写失败测试**

```ts
// packages/web/src/pages/authResponsive.test.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("auth and misc responsive", () => {
  it("stacks login at 959", () => {
    const login = read("src/pages/LoginPage.vue");
    expect(login).toContain("@media (max-width: 959px)");
    expect(login).not.toContain("@media (max-width: 860px)");
  });
  it("tightens setup at 639", () => {
    const setup = read("src/pages/SetupPage.vue");
    expect(setup).toContain("@media (max-width: 639px)");
    expect(setup).not.toContain("@media (max-width: 520px)");
    expect(setup).toMatch(/padding:\s*var\(--space-6\)/);
  });
  it("uses the narrow shell for result pages", () => {
    for (const file of ["ForbiddenPage.vue", "ProjectEmptyPage.vue"]) {
      expect(read(`src/pages/${file}`)).toContain("qj-page qj-page--narrow");
    }
  });
  it("keeps the auth theme toggle clear on phones", () => {
    const theme = read("src/ui/theme.css");
    expect(theme).toMatch(/@media \(max-width: 639px\)[\s\S]*?\.auth-theme-toggle[\s\S]*?top:\s*8px/s);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/authResponsive.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `LoginPage`：860 → 959；面板 padding 在 639 降到 20；品牌区/评分色块居中允许换行。
- `SetupPage`：520 → 639；卡片 padding `var(--space-6)`；品牌行 `flex-wrap: wrap`。
- `ForbiddenPage` / `ProjectEmptyPage`：根节点加 `qj-page qj-page--narrow` 或等效窄容器；639 下 `el-result`/`el-empty` 图片缩小、按钮全宽。
- `theme.css`：加 639 块，`.auth-theme-toggle { top: 8px; right: 8px; }`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/authResponsive.test.ts src/pages/authSetup.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/web/src/pages/LoginPage.vue packages/web/src/pages/SetupPage.vue packages/web/src/pages/ForbiddenPage.vue packages/web/src/pages/ProjectEmptyPage.vue packages/web/src/ui/theme.css packages/web/src/pages/authResponsive.test.ts
git commit -m "feat(web): make auth and empty pages responsive"
```

### Task 22: 可复制规范、全局契约测试与最终验收

**Files:**
- Create: `docs/ui/qj-ui-spec.md`
- Modify: `packages/web/src/ui/responsiveContract.test.ts`（扩展到全部工作台文件）
- Create: `packages/web/src/ui/dialogUsage.test.ts`
- Create: `packages/web/src/ui/pageShellUsage.test.ts`
- Create: `packages/web/src/pages/phoneSmoke.test.ts`
- Test: 全部前端测试 + 构建

**Interfaces:**
- Consumes: 前面所有任务。
- Produces: 姐妹项目复制文档；全局断点/弹窗/页面壳契约测试。

- [ ] **Step 1: 写全局失败测试**

```ts
// packages/web/src/ui/dialogUsage.test.ts
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = resolve(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".vue") ? [full] : [];
  });
}

describe("dialog usage", () => {
  it("uses AppDialog everywhere outside the primitive", () => {
    const files = [...walk(resolve(process.cwd(), "src/pages")), ...walk(resolve(process.cwd(), "src/components"))];
    const offenders = files.filter((file) => {
      const source = readFileSync(file, "utf8");
      return source.includes("<el-dialog") && !file.endsWith("AppDialog.vue");
    });
    expect(offenders).toEqual([]);
  });
});
```

```ts
// packages/web/src/ui/pageShellUsage.test.ts
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const AUTH_OR_REDIRECT = new Set(["LandingPage.vue", "LoginPage.vue", "SetupPage.vue", "RoundRedirectPage.vue"]);

describe("page shell usage", () => {
  it("gives every workbench page the shared shell", () => {
    const dir = resolve(process.cwd(), "src/pages");
    const offenders = readdirSync(dir)
      .filter((name) => name.endsWith(".vue") && !AUTH_OR_REDIRECT.has(name))
      .filter((name) => !readFileSync(resolve(dir, name), "utf8").includes("qj-page"));
    expect(offenders).toEqual([]);
  });
});
```

把 `responsiveContract.test.ts` 的 `FILES` 从两个基础文件扩展为递归扫描 `src/**/*.vue` 与 `src/**/*.css`，排除 `src/pages/LandingPage.vue` 与 `src/components/landing/**`；断言所有 `@media (max-width: Npx)` 的 N ∈ {639, 959, 1279}。递归 `walk()` 可直接复用 `dialogUsage.test.ts` 的实现。

`src/pages/phoneSmoke.test.ts` 复用现有页面测试的 API mock 与 fixture：`dashboard.test.ts`、`performanceRecords.test.ts`、`membersProjects.test.ts`、`llmRoster.test.ts`、`examPage.test.ts`。每个用例：`mockViewport(375)` → 挂载页面 → 用 `await new Promise((resolve) => setTimeout(resolve, 0))` 等数据 flush（与现有页面测试同一方式）→ 断言 `.qj-page` 存在、`.page-header__title` 存在、初始 `.el-dialog` 为 null。Rating/Arbitration 已由 Task 8 的源码测试与 `taskPatterns.test.ts` 覆盖，不重复挂载。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/dialogUsage.test.ts src/ui/pageShellUsage.test.ts src/ui/responsiveContract.test.ts`
Expected: FAIL，列出尚未迁移的弹窗/页面/断点。

- [ ] **Step 3: 修复剩余项并写规范**

- 逐条修掉 JSON 列出的文件（若前面任务有遗漏）。
- 创建 `docs/ui/qj-ui-spec.md`，按 spec §15.1 的 12 节写；包含断点表、token 表、外壳阶梯、页面模板、DataTable `mobile` 元数据、AppDialog API、任务页模板、测试契约、复制文件清单、允许改/不允许改、验收清单、变更记录。
- 在规范中写明版本 `v1.1 · Responsive` 与「次级项目不得修改 639/959/1279」。

- [ ] **Step 4: 全量测试与构建**

Run: `cd packages/web && pnpm test`
Expected: 全部 PASS。

Run: `cd packages/web && pnpm build`
Expected: 构建成功，无新增依赖。

- [ ] **Step 5: 四档视觉走查**

启动本地演示：

```bash
cd packages/web && pnpm build
cd ../server && DEMO_MODE=true CREDENTIAL_KEY=$(openssl rand -hex 32) pnpm dev
```

打开 `http://localhost:3000`（`demo-admin@queryjudge.dev / demo2026`），在 375 / 768 / 1024 / 1440 四档逐页检查 spec §18.2 的页面清单：

- 在 DevTools Console 执行 `document.documentElement.scrollWidth <= document.documentElement.clientWidth`，每页必须为 `true`。
- 检查弹窗可滚动到底、主操作可达、评分按钮不挤成竖条、深/浅主题对比度正常。
- 发现的问题先修，再重跑 `pnpm test` 与 `pnpm build`。

- [ ] **Step 6: 提交**

```bash
git add docs/ui/qj-ui-spec.md packages/web/src/ui/responsiveContract.test.ts packages/web/src/ui/dialogUsage.test.ts packages/web/src/ui/pageShellUsage.test.ts
git commit -m "docs(web): publish portable responsive UI spec and final gates"
```

---

## 任务顺序与依赖

按 Task 1 → 22 顺序执行。依赖关系：

- Task 3、4、5、6、7 依赖 Task 1、2。
- Task 8 依赖 Task 5、6。
- Task 9、10 依赖 Task 2、5、7。
- Task 11 依赖 Task 4、7。
- Task 12–18 依赖 Task 4、7。
- Task 19 依赖 Task 4、7。
- Task 20 依赖 Task 4。
- Task 21 依赖 Task 2。
- Task 22 依赖全部。

## 自检记录

- Spec 覆盖：§7 契约 → Task 1/2/22；§8 外壳 → Task 3；§9 页面模式 → Task 5/6 与各页面任务；§10 数据展示 → Task 7/9/10/11/14/15/18；§11 浮层 → Task 4 与各迁移任务；§12 任务页 → Task 8；§13 管理页 → Task 12–18；§14 认证 → Task 21；§15 复制规范 → Task 22；§18 测试 → 每个任务 + Task 22。
- 类型一致：`DataColumn.mobile` 字段名在 Task 7 定义，后续任务只使用 `primary/order/hidden/action`；`useIsPhone/useIsCompact` 在 Task 1 定义，后续任务直接消费。
- Review Focus 的 5 条均有对应测试：1 → Task 7；2 → Task 4 + 迁移任务的现有测试；3 → Task 7；4 → Task 3；5 → Task 7/16/17 + Task 22 视觉走查。
