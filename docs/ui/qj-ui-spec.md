# QJ UI Spec — v1.1 · Responsive

> 本文件是 QueryJudge 工作台的**可移植 UI 规范**，供姐妹项目整份复制。
> 版本：`v1.1 · Responsive`。变更必须更新第 12 节变更记录。
>
> **硬规则：次级项目不得修改 639 / 959 / 1279 这三个断点数值，也不得新增
> `max-width` 断点。** 如业务确实需要偏离，只能在第 12 节登记「项目差异」并写明原因，
> 不得静默改动。

- 适用：所有登录后的工作台页面（列表、报表、管理、配置、任务页、认证与杂项页）。
- 不适用：营销 Landing 页（`src/pages/LandingPage.vue` 与 `src/components/landing/**`），
  它允许自己的视觉节奏与断点，不参与本规范。
- 交付形态：本规范 + 第 11 节文件清单 + 第 10 节契约测试。

---

## 1. 设计原则

1. **边界优先**：响应式以内容宽度和断点边界为准，不用魔法数字；优先让容器
   `min-width: 0` 与 `minmax(min(100%, X), 1fr)` 自然收敛，不为个别页面加断点。
2. **直角**：`--radius: 0px`；卡片、弹窗、标签、按钮统一无圆角。
3. **等宽数字**：指标、ID、计数使用 `--font-mono` + `tabular-nums`，便于纵向对齐。
4. **蓝色只做交互**：`--accent` 只用于链接、主按钮、焦点与当前态；不用蓝色做装饰底色。
5. **手机不是缩小版桌面**：列表在手机变卡片，弹窗近全屏，任务页单列；关键字段不丢，
   只允许隐藏重复信息。
6. **桌面外观不回退**：响应式只新增窄屏行为，不重做桌面视觉语言。

---

## 2. Tokens

Tokens 定义在 `src/ui/tokens.css`，`html.dark` 覆盖颜色。以下是可复制的最小集合。

### 2.1 颜色 / 字体 / 间距

```css
:root {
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
  --accent-soft: rgba(2, 103, 254, 0.08);
  --focus: #0267FE;

  --success: #15803D;
  --warning: #B45309;
  --danger: #BE123C;
  --info: #64748B;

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
}
```

### 2.2 容器 / 外壳 / 触摸

```css
:root {
  /* content containers */
  --content-narrow: 860px;    /* 判分 / 仲裁 / 考试 / 403 / 空项目 */
  --content-default: 1120px;  /* 列表 / 报表 / 管理 */
  --content-wide: 1280px;     /* 轮次详情 / LLM roster */
  --content-form: 440px;      /* Setup / 登录卡片 */

  /* app shell */
  --shell-aside: 220px;
  --shell-aside-compact: 184px;
  --shell-header: 56px;
  --shell-header-phone: 48px;
  --page-pad: 24px;

  /* touch */
  --tap-min: 36px;
  --tap-primary: 40px;
}

@media (max-width: 959px) {
  :root { --page-pad: 16px; }
}

@media (max-width: 639px) {
  :root { --page-pad: 12px; }
}
```

实际可用内容宽：

| 视口 | 侧栏 | 页面内边距 | 可用内容宽 |
|---|---|---|---|
| 375 | 0（抽屉） | 12 × 2 | 351 |
| 768 | 0（抽屉） | 16 × 2 | 736 |
| 960 | 184 | 24 × 2 | 728 |
| 1024 | 184 | 24 × 2 | 792 |
| 1280 | 220 | 24 × 2 | 1012 |
| 1440 | 220 | 24 × 2 | 1172 |

---

## 3. 断点契约

工作台（非 Landing）只允许三档边界。CSS 写「边界减 1」，JS 用同一字符串。

| 档位 | 宽度 | CSS 查询 | JS 查询 | 含义 |
|---|---|---|---|---|
| Phone | `< 640` | `@media (max-width: 639px)` | `(max-width: 639px)` | 手机；单列、卡片、近全屏弹窗 |
| Tablet | `640–959` | `@media (max-width: 959px)` | `(max-width: 959px)` | 平板竖屏/小窗；抽屉导航，表格横向滚动 |
| Laptop | `960–1279` | `@media (max-width: 1279px)` | `(max-width: 1279px)` | 小笔记本；侧栏收窄到 184px |
| Desktop | `≥ 1280` | 默认样式 | — | 桌面形态 |

规则：

- 只允许 `639 / 959 / 1279` 三个 `max-width` 数值；**不得新增**。
- 边界值 640/960/1280 属于更大的档位，所以查询统一写减 1，避免 959/960 不一致。
- `prefers-reduced-motion`、`pointer: coarse`、`hover: hover` 等功能性查询不受此限。
- 组件特有断点必须写进本文件并说明原因；当前工作台没有例外（Landing 除外）。
- 断点字符串在 JS 侧只能来自 `src/ui/breakpoints.ts` 的 `BREAKPOINT` / `MEDIA_QUERY`，
  不得手写媒体查询字符串。

```ts
export const BREAKPOINT = { phoneMax: 639, tabletMax: 959, laptopMax: 1279 } as const;

export const MEDIA_QUERY = {
  phone: `(max-width: ${BREAKPOINT.phoneMax}px)`,
  compact: `(max-width: ${BREAKPOINT.tabletMax}px)`,
  laptop: `(max-width: ${BREAKPOINT.laptopMax}px)`,
} as const;

// src/composables/useMediaQuery.ts
useIsPhone();   // <= 639
useIsCompact(); // <= 959
```

---

## 4. 外壳行为（AppLayout）

| 宽度 | 侧栏 | 顶栏第一行 | 身份区 |
|---|---|---|---|
| ≥1280 | 220px 常驻 | 品牌 · 项目切换 280 · 新建（文字） · 主题 · Token · 姓名+邮箱 · 退出 | 完整 |
| 960–1279 | 184px 常驻 | 品牌 · 项目切换（流式，max 240） · 新建（文字） · 主题 · Token · 姓名 · 退出 | 邮箱隐藏 |
| 640–959 | 抽屉 | 汉堡 · 品牌 · 项目切换（流式，min 120） · 新建（图标） · 主题 · 头像菜单 | 头像菜单：身份 / Token / 退出 |
| <640 | 抽屉 | 第一行：汉堡 · 品牌 · 弹簧 · 主题 · 新建（图标） · 头像菜单；第二行：项目切换全宽 | 头像菜单：身份 / Token / 退出 |

- 顶栏高度：`≥640` 为 56px；`<640` 两行（48 + 44，含 4px 行距），
  通过 CSS 覆盖 `--el-header-height: auto`。
- 汉堡按钮 40×40，带 `aria-label`、`aria-expanded`、`aria-controls="app-nav-drawer"`。
- 头像菜单用 `el-dropdown`：触发器显示姓名首字或用户图标，`aria-label` 为用户名；
  菜单项含只读身份、API Token、退出。手机 `<640` 时 Token 与退出只出现在菜单里。
- 新建按钮 `<960` 只显示 `+` 图标，`aria-label` 沿用 `layout.newEvaluation`。
- 主题切换在所有宽度保留在顶栏，不放进菜单。
- `<960` 侧栏 `display: none`，同一份 `buildNavSections` 结果渲染进 `el-drawer`：
  `direction="ltr"`、`size="280px"`、`max-width: 84vw`、`with-header="false"`；
  抽屉只在 `isCompact` 时用 `v-if` 渲染。路由变化、点击菜单、按 Esc、切到 ≥960 时关闭；
  关闭后焦点回到汉堡按钮。
- 抽屉底部保留当前用户身份（姓名 + 邮箱）与退出按钮；顶栏的 `.app-user*` 隐藏规则
  必须限定在 `.header-user` 下，否则 teleport 的抽屉内容会被一起隐藏。
- 主内容：`.app-main { padding: var(--page-pad); }`；
  demo banner 负边距为 `calc(-1 * var(--page-pad))`。
- 目标：任何页面都不需要**页面级**横向滚动。

---

## 5. 页面模板

### 5.1 页面容器（`src/ui/layout.css`）

```css
.qj-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
  width: 100%;
  max-width: var(--content-default);
  margin: 0 auto;
  min-width: 0;
}

.qj-page--narrow { max-width: var(--content-narrow); }
.qj-page--wide   { max-width: var(--content-wide); }
.qj-page--form   { max-width: var(--content-form); }

@media (max-width: 639px) {
  .qj-page { gap: var(--space-4); }
}
```

- 每个工作台页面根节点 = 页面自己的 class + `.qj-page`（可叠加修饰符）：
  ```vue
  <div class="members-page qj-page">
  <div class="exam-page qj-page qj-page--narrow">
  <div class="llm-configs-page qj-page qj-page--wide">
  ```
- 例外：`LoginPage` / `SetupPage` 自带 440px 认证外壳（`.login-shell` / `.setup-shell`），
  不使用 `.qj-page`，因此 `pageShellUsage` 契约测试将它们豁免；认证页的左右留白由
  页面自身的 `padding` 提供。
- 页面 class 只放该页特有样式；页面级左右 padding 由 `.app-main` 提供，页面内不重复。
- 容器选择：任务/认证/结果页 `--narrow`；列表/报表/管理 `default`；轮次详情/LLM `--wide`。
- `.qj-page--form` / `--content-form` 保留为可选 kit 工具类（复制项目若需要 440px 内容壳可用）；
  当前 QJ 的登录/Setup 不消费它们，不要为凑壳而改造认证页。

### 5.2 页头与区块头

```vue
<PageHeader :title="t('page.members.title')" :subtitle="t('page.members.subtitle')">
  <template #actions><AppButton>邀请成员</AppButton></template>
</PageHeader>
```

- `PageHeader` props：`title`、`subtitle?`；slots：`meta`、`actions`。
- `SectionHeader` props：`title`、`description?`；slots：`actions`。
- `<640` 两者都纵向：标题在上、操作在下；操作区 `flex-wrap: wrap`，子按钮 `max-width: 100%`。
- 禁止在页面里给 `.page-header__actions` 写死宽度或 `flex-shrink: 0` 覆盖。

### 5.3 筛选栏

```vue
<FilterBar>
  <el-input class="search" />
  <AppSelect class="status" />
</FilterBar>
```

- `FilterBar` `<960` 纵向；`<640` 所有字段 `flex: 1 1 100%; width: 100%`。
- 用 `:deep()` 覆盖页面固定宽度（`max-width: 280px`、`width: 220px` 等）。
- 批量操作与筛选字段分行，按钮不挤成不可读窄条。

### 5.4 表单

- 表单网格：`≥960` 两列；`<960` 单列。手机 `label-position="top"`。
- 弹窗内表单同样单列；输入/日期/下拉 `<640` 全宽；去掉 160/220px 固定列宽。

### 5.5 空态 / 错态 / 加载

- `EmptyState`：手机图标缩小、描述 `max-width: 100%`、操作按钮全宽。
- `ErrorState`：`<640` 纵向，重试按钮在主文案下方（`role="alert"` 保留）。
- 加载遮罩覆盖卡片容器；骨架屏保留布局。

### 5.6 标签页

- `AppTabs` 窄屏横向滚动、不换行，保留 `el-tabs__nav-wrap` 箭头；
  四个以内标签在 375px 下必须可点，文字不截断成单字。

---

## 6. 数据展示

### 6.1 DataTable 卡片模式

`DataTable` 内置响应式呈现：

- `≥640`：`el-table`；`<960` 自动禁用 `fixed` 列（`fixed` 在窄屏会吃掉滚动区）。
- `<640`：渲染卡片列表，不渲染 `el-table`（避免重复焦点）。
- 卡片：主列标题（label 小字 + value 14px/600 大字）→ 字段 `dl`（label 固定 88px，
  value `overflow-wrap: anywhere`）→ 底部操作区（`@click.stop` 隔离行点击）。
- 空数据渲染 `emptyText`；加载遮罩共用；`rowClick` 在卡片上同样触发。
- 有 `@row-click` 消费者时卡片是键盘按钮：`role="button"`、`tabindex="0"`、
  Enter/Space 触发；`rowClassName` 同样应用到卡片（样式不因断点丢失）。
- 标题列回退只考虑非操作列；操作列即使声明在最前也不会被复用为卡片标题。

### 6.2 列元数据 API

```ts
interface DataColumnMobile {
  /** 卡片标题列；默认取第一个未隐藏的列。 */
  primary?: boolean;
  /** 卡片字段顺序，数字小的在前；默认按列声明顺序。 */
  order?: number;
  /** 手机卡片不展示该列（仅用于冗余信息）。 */
  hidden?: boolean;
  /** 卡片底部操作列；默认把 fixed === "right" 的列视为操作列。 */
  action?: boolean;
}

interface DataColumn {
  key: string;
  label: string;
  width?: string | number;
  minWidth?: string | number;
  align?: "left" | "right" | "center";
  mono?: boolean;
  overflowTooltip?: boolean;
  fixed?: boolean | "left" | "right";
  mobile?: DataColumnMobile;
}
```

```ts
{ key: "query_text", label: "查询", mobile: { primary: true, order: 1 } }
{ key: "reason", label: "理由", mobile: { order: 5 } }
{ key: "internal_id", label: "ID", mobile: { hidden: true } }
{ key: "actions", label: "操作", fixed: "right", mobile: { action: true } }
```

- 桌面列数组顺序不变；`mobile` 只影响手机卡片。
- 自定义 `cell-*` 插槽在卡片中复用（slot props：`{ row, value, column, index }`），
  保证状态标签、进度条、操作按钮与桌面一致。
- 兼容：`window.matchMedia` 不存在时按桌面处理，现有测试行为不变。

```vue
<DataTable :columns="columns" :rows="rows" :loading="loading" empty-text="暂无数据"
  @row-click="openRow">
  <template #cell-actions="{ row }">
    <AppButton @click.stop="edit(row)">编辑</AppButton>
  </template>
</DataTable>
```

### 6.3 表格策略

| 场景 | 桌面 | 640–959 | <640 |
|---|---|---|---|
| DataTable 页面 | 现有表格 | 表格 + 禁用固定列 + 容器横向滚动 | 卡片 |
| 自定义选择/展开表 | 现有表格 | 表格 + 横向滚动 | 自定义卡片 |
| 嵌套判定表 | 现有表格 | 表格 + 横向滚动 | 全屏弹窗内横向滚动表格 |
| 多列校准明细 | 现有表格 | 横向滚动 | 弹窗内横向滚动 |

- 平板用 `overflow-x: auto` 容器 + `min-width`，不以页面级滚动兜底。
- 手机卡片保留所有关键字段；只允许 `mobile.hidden` 隐藏重复信息。
- 长文本换行，不用 `white-space: nowrap`；数字/ID 等宽并允许 `overflow-wrap: anywhere`。

### 6.4 指标与卡片网格

```css
.qj-metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  gap: var(--space-4);
  min-width: 0;
}
```

- 所有 `repeat(auto-fit, minmax(150px, 1fr))` 必须写成 `minmax(min(100%, 150px), 1fr)`。
- 手机指标默认两列；容器不足约 312px 时由 `min()` 自然降为单列，**不新增 359px 断点**。
- Roster 卡片 `<960` 单列；卡内指标 `<640` 两列。

---

## 7. 浮层

### 7.1 AppDialog（唯一弹窗入口）

```ts
interface AppDialogProps {
  modelValue: boolean;
  title?: string;              // 默认 ""
  width?: string;              // 默认 "560px"
  closeOnClickModal?: boolean; // 默认 true
  top?: string;                // 桌面默认 "15vh"
}
// emits: update:modelValue(boolean), close()
// slots: default, header({ titleId, titleClass }), footer（有 footer slot 才渲染）
// 其余 attrs/listeners 透传到 ElDialog（destroy-on-close、@closed、before-close 等）
```

```vue
<AppDialog v-model="visible" title="邀请成员" width="440px" :close-on-click-modal="false">
  ...
  <template #footer><AppButton>保存</AppButton></template>
</AppDialog>
```

行为：

- `≥640`：`width: min(<width>, calc(100vw - 32px))`，`top: <top ?? 15vh>`。
- `<640`：`width: calc(100vw - 16px)`，`top: 8px`、`--el-dialog-margin-top: 8px`；
  body `max-height: calc(100dvh - 160px)` + `overflow-y: auto`，内容在弹窗内部滚动到底。
- 禁止直接写 `<el-dialog>`；所有弹窗必须经 `AppDialog`，由契约测试强制。
- 自定义 `header` 插槽**必须**消费插槽参数 `titleId`（绑到标题元素），可选消费
  `titleClass`。ElDialog 在空 `title` + header slot 时把 `aria-labelledby` 指向
  `titleId`；不绑定会留下悬空引用、弹窗无无障碍名称。
  ```vue
  <template #header="{ titleId, titleClass }">
    <span :id="titleId" :class="titleClass">自定义标题</span>
  </template>
  ```
- 84% 宽度在手机上同样走 `calc(100vw - 16px)`，桌面保持 `min(84%, calc(100vw - 32px))`。

### 7.2 复杂弹窗

- **创建轮次向导**：手机近全屏；`el-steps` 保持 4 步但字号 12px，必要时横向滚动；
  模式卡 `<640` 单列；`el-descriptions :column="2"` 在手机改 1。
- **QuerySet 向导**：步骤头允许换行/横向滚动；元数据网格单列；
  配额浮层宽度 `min(320px, calc(100vw - 48px))`。
- **导入向导**：结果摘要三列改单列；预览表横向滚动。
- 抽屉与弹窗都 teleport 到 body；抽屉打开时不叠弹窗；关闭后恢复焦点。

---

## 8. 任务页模板（评分 / 仲裁 / 考试）

```text
.qj-page.qj-page--narrow
└─ TaskShell(kind="rating" | "arbitration", completed, total)
   ├─ #header  → 任务类型 / 进度 / 额外信息
   ├─ default  → QueryProductCard + GradeScale + GradingPanel
   └─ #footer  → 粘性提交条
```

- 容器 `--content-narrow`；手机页面间距 16px。
- `QueryProductCard`：`<640` 商品图与信息纵向堆叠；图片宽 100%、高 ≤240px、
  `object-fit: contain`。
- `GradeScale`：4 列（≥960）→ 2 列（640–959）→ 1 列（<640）；按钮高 ≥64px。
- 提交区 `<640` 粘性贴底（`position: sticky; bottom: 0`）：背景 `var(--bg)`、
  上边框、底部安全区 `max(var(--space-2), env(safe-area-inset-bottom))`；
  提交按钮 `width: 100%`，删除 `min-width: 160px`。
- `TaskShell` 头部 `<640` 纵向：类型/进度一行，额外信息下一行。
- 仲裁判定网格 `<640` 单列；640–959 两列。
- 考试页：面板 padding 16px；结果分数 40px → 32px；开始按钮全宽。
- 键盘快捷键（0–3、Enter、Ctrl/Cmd+Enter）不变；手机不依赖键盘也完整可操作。

---

## 9. 可访问性与触摸

- 页面标题 `20px`，`<640` 降为 `18px`；副标题 13px（手机 12px）；正文最小 12px。
- 指标数字等宽 + `tabular-nums`。
- 手机主操作与图标按钮触摸高度 ≥ `--tap-primary`（40px）；表格内文字按钮可保留
  32px，但操作列同时提供卡片底部按钮，不做唯一入口。
- `@media (pointer: coarse)` 统一提升命中区（`src/ui/layout.css`，全局，覆盖 teleport 到 body 的层）：
  - `.qj-page .el-button--primary`、AppDialog footer 按钮、卡片操作区按钮/`AppButton`、
    抽屉退出按钮、认证页主题切换 → `min-height/min-width: var(--tap-primary)`（40px）；
  - 失效卡片“展开对比”等密集次级控件 → `var(--tap-min)`（36px）。
  - 命中区用 `min-*` 放大，不改变细指针（桌面）密度。
- 汉堡：`aria-label` / `aria-expanded` / `aria-controls`；头像菜单 `aria-label` 为用户名；
  抽屉自行管理焦点陷阱，关闭回焦汉堡。
- 错误块 `role="alert"`；加载遮罩 `role="status"`。
- 深/浅主题在手机端对比度不退化；焦点环始终可见。
- 所有交互元素键盘可达；弹窗关闭后焦点回到触发元素。

---

## 10. 测试契约与验收清单

### 10.1 自动化契约（复制项目最小集合）

| 测试 | 断言 |
|---|---|
| `src/ui/responsiveContract.test.ts` | 递归扫描 `src/**/*.{vue,css,scss,less,sass}`（排除 `LandingPage.vue` 与 `components/landing/**`），由 `breakpointViolations()` 检查每个 `@media` 前导：仅允许 `max-width` + `px` + 值 `∈ {639, 959, 1279}`；`min-width`、`em/rem`、小数、CSS range 语法（`width <= 800px` / `800px <= width`）均为违规；`prefers-*` / `pointer:` / `hover:` 等功能性查询放行。另断言 `--content-*`、`--page-pad`、`--tap-*` 存在、`.qj-page` 三档存在、`layout.css` 在 `tokens.css` 与 `theme.css` 之间导入；自测表覆盖上述违规/放行写法 |
| `src/ui/dialogUsage.test.ts` | 递归扫描整个 `src`，仅豁免精确相对路径 `src/ui/primitives/AppDialog.vue`；其他 `.vue` 不得包含 `<el-dialog>`/`<ElDialog>`（标签名大小写不敏感）；自测证明 `AppDialog.vue` 豁免、`<ElDialog>` 被抓 |
| `src/ui/pageShellUsage.test.ts` | 递归扫描 `src/pages`，除 Landing/Login/Setup/RoundRedirect 外，每个页面必须有独立的 `qj-page` **class token**（只解析静态 `class="..."` 属性值并按空白分词；`:class` 绑定不在识别范围）；`qj-page--narrow`、仅 modifier、注释/正文中的字符串不算；自测覆盖 token 与非 token 情形 |
| `src/composables/useMediaQuery.test.ts` | mock `matchMedia`，断言初始值、change 事件、监听清理 |
| `src/components/AppLayout.responsive.test.ts` | 窄屏汉堡开抽屉、菜单/路由关闭、`aria-expanded`、切桌面关闭；抽屉底部身份块可见（姓名/邮箱/退出）；点击开抽屉（不预聚焦）后 Esc 关闭回到汉堡焦点 |
| `src/ui/patterns/dataTableResponsive.test.ts` | 手机卡片结构、标题列（排除操作列）、字段顺序（`mobile.order`）、隐藏列、body `cell-*` 插槽、操作 slot、rowClick、`rowClassName`、可点击卡片的 role/tabindex/Enter/Space；桌面仍 `el-table`；<960 关闭 `fixed` 列 |
| `src/ui/primitives/appDialogResponsive.test.ts` | 手机 `calc(100vw - 16px)`、桌面 `min(560px, calc(100vw - 32px))`、自定义 header 的 `titleId`/`titleClass`、`before-close` 等 attrs/事件透传 |
| `src/pages/phoneSmoke.test.ts` | 375px 挂载 Exam/Dashboard/Performance/Members/LlmConfigs，断言 `.qj-page`、`.page-header__title`、初始无 `.el-dialog` |

约定：

- 测试从 `packages/web` 运行：`pnpm test`（`vitest run`）。
- 视口 mock 用 `src/test/viewport.ts` 的 `mockViewport(width)` / `restoreViewport()`。
- 页面数据 flush 与现有页面测试一致（微任务后 `setTimeout(0)` 或 `vi.waitFor`）。
- 不为迁就新布局修改现有断言，除非断言的是已废弃的桌面细节。

### 10.2 验收清单（复制后逐项打勾）

> 下列条目分为「契约测试可机检」与「requires manual walkthrough」。契约测试只保证
> 断点、弹窗入口与页面壳 token；控件可见性、两行顶栏、焦点回归与触摸目标必须在
> 375 / 768 / 1024 / 1440 的人工走查中确认，不能用测试绿灯代替。

- [ ] 375 / 768 / 1024 / 1440 四档无页面级横向滚动：
      `document.documentElement.scrollWidth <= document.documentElement.clientWidth` 为 `true`
      （requires manual walkthrough）。
- [ ] 侧栏在 <960 变为抽屉，路由切换自动关闭（requires manual walkthrough）。
- [ ] 抽屉关闭后焦点回到汉堡按钮（requires manual walkthrough）。
- [ ] 顶栏在 <640 为两行（48 + 44，含 4px 行距），项目切换不挤压其他操作
      （requires manual walkthrough）。
- [ ] 控件可见性阶梯正确：<1280 隐藏邮箱，<960 隐藏 Token/退出/文字新建，
      <640 Token 与退出只出现在头像菜单（requires manual walkthrough）。
- [ ] 抽屉底部可见当前用户姓名/邮箱与退出按钮（requires manual walkthrough）。
- [ ] 所有列表在 <640 变为卡片，操作按钮可点，字段不丢；有行点击时卡片可 Tab 聚焦并用
      Enter/Space 打开（requires manual walkthrough）。
- [ ] 所有弹窗在 375 不溢出，内容可滚动到底；自定义 header 弹窗有可读的无障碍名称
      （requires manual walkthrough）。
- [ ] 评分按钮在 375 单列、≥960 四列（requires manual walkthrough）。
- [ ] 表单在 <960 单列。
- [ ] 触摸目标 ≥40px（主操作/图标按钮，requires manual walkthrough）。
- [ ] 深色与浅色主题在手机端对比度不退化（requires manual walkthrough）。
- [ ] 现有测试全绿，`pnpm build` 通过。

视觉走查页面：登录、Setup、Dashboard、Rounds、RoundDetail（4 Tab）、Rating、Arbitration、
Exam、MyRecords、Queries、QuerySets、GoldenBank、Performance、SearchSources、
LlmConfigs（含校准弹窗）、Members、Projects、ApiTokens、Forbidden、ProjectEmpty。

契约测试的已知边界（复制后必须知晓）：

- **媒体查询扫描的边界。** 契约测试覆盖 `min-width` / `max-width` 与 CSS range 语法
  （`width <= 800px` 等），但不扫描 `device-width`、`height` 等其他媒体特性，也不扫描
  `.ts` 文件中的媒体查询字符串。JS 断点只能靠约定从 `src/ui/breakpoints.ts` 的
  `BREAKPOINT` / `MEDIA_QUERY` 取用；契约测试不强制，代码评审需检查是否手写了媒体查询字符串。
- **`hasPageShell` 只理解静态 `class="..."` 属性。** `:class` 的数组/对象绑定以及
  任何带引号的表达式（包括 `:class="'qj-page'"`）均不会被识别；当前所有工作台页面均使用
  静态 `class`，新增页面请沿用静态写法，否则需人工确认。

---

## 11. 复制步骤与「不要改」清单

### 11.1 复制文件清单

| 类别 | 文件 |
|---|---|
| tokens / 布局 | `src/ui/tokens.css`、`src/ui/layout.css`、`src/ui/theme.css` |
| 断点 | `src/composables/useMediaQuery.ts`、`src/ui/breakpoints.ts`、`src/test/viewport.ts` |
| 外壳 | `src/components/AppLayout.vue`（品牌、项目切换、导航数据换成项目自身） |
| 共享模式 | `src/ui/patterns/PageHeader.vue`、`SectionHeader.vue`、`FilterBar.vue`、`DataTable.vue`、`TaskShell.vue`、`EmptyState.vue`、`ErrorState.vue`、`MetricTile.vue`；`src/ui/primitives/AppTabs.vue` |
| 浮层 | `src/ui/primitives/AppDialog.vue` |
| 任务模式 | `src/components/GradingPanel.vue`、`src/ui/patterns/GradeScale.vue`、`src/ui/patterns/QueryProductCard.vue` |
| 契约测试 | `src/ui/responsiveContract.test.ts`、`src/ui/dialogUsage.test.ts`、`src/ui/pageShellUsage.test.ts`、`src/pages/phoneSmoke.test.ts` |
| 文档 | `docs/ui/qj-ui-spec.md` |

复制步骤：

1. 先放 tokens/布局/断点与 `main.ts` 导入顺序（tokens → layout → theme）。
2. 复制 `AppLayout` 外壳并替换品牌、项目切换、导航数据源。
3. 复制共享模式与 `AppDialog`，再按页面模板迁移页面。
4. 复制契约测试，先让它们全绿，再做业务页面。
5. 按第 10.2 节做四档视觉走查并逐项打勾。

### 11.2 允许改 / 不允许改

- **允许改**：品牌组件、导航数据源、路由、接口、页面业务组件、i18n 文案。
- **不允许改**：
  - 断点数值 `639 / 959 / 1279`；
  - `.qj-*` 类名；
  - token 名（`--content-*`、`--shell-*`、`--page-pad`、`--tap-*`）；
  - `DataTable.mobile` 的 `primary/order/hidden/action` 语义；
  - `AppDialog` 的宽度/头部/slot/attrs 透传 API；
  - DataTable 卡片模式行为（含 `<960` 禁用 `fixed`）。
- 姐妹项目若必须偏离：在第 12 节新增一条「项目差异」，写清原因与影响；
  **不要静默改断点或复制一份分叉的 token 文件。**

---

## 12. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.1 · Responsive | 2026-12-09 | 首个可移植版本：三档断点、容器/外壳/触摸 token、页面模板、DataTable 卡片模式、AppDialog 流体宽度、任务页模板、全局契约测试。 |
| — | — | 姐妹项目差异请追加在此表下方，格式：`项目 / 日期 / 差异 / 原因 / 影响页`。 |
