# QueryJudge 工作台响应式设计（QJ UI Spec v1.1 · Responsive）

日期：2026-12-09
状态：待批准
范围：`packages/web`（前端）。所有非 Landing 页面、应用外壳与 `src/ui` 共享层；不改 Worker / D1 / API / 判定语义。
关联：`docs/superpowers/specs/2026-12-04-ai-first-ui-design.md` §11 已写下「≥1280 / 960–1279 / <960」的方向，但外壳与页面从未实现。本文件把该方向落成可执行、可复制、可测试的规范。

## 1. 意图与为什么

QueryJudge 是一套数据密集的 B2B 工作台：侧栏 + 顶栏 + 表格 + 弹窗 + 判分/仲裁任务。当前所有页面都按桌面宽度设计：

- `AppLayout.vue` 没有任何媒体查询：固定 220px 侧栏、56px 单行顶栏（品牌 + 280px 项目切换 + 新建 + 主题 + Token + 姓名/邮箱 + 退出）。
- 375px 视口下主内容区只剩 **115px**（375 − 220 侧栏 − 40 `el-main` 内边距），任何页面都无法使用。
- 全工作台只有 15 个 `@media` 块，断点散落为 520/599/640/720/760/860/959/960/1100，没有统一约定。
- 弹窗宽度写死 420–860px，手机上必然溢出；表格固定列在手机上会吃掉整个视口。
- 记录中的设计意图（<960 侧栏抽屉、卡片单列）从未落地。

这次要做的是**全量手机优先**（用户已确认）：375px 起所有工作台页面不出现页面级横向溢出；判分、仲裁、考试等任务闭环在手机上可完整操作；管理/配置页的表格在手机上转为卡片列表，弹窗近全屏。桌面端视觉不重做，只补窄屏层级。

同时，QJ 的 UI 规范要能被姐妹项目 Copy/Paste 复用。因此本方案不只是 QJ 的补丁，而是一套**可移植的工作台响应式契约**：断点、容器、组件 API、页面模板、验收清单与复制步骤都写成稳定规范，放进 `docs/ui/`，姐妹项目复制代码与文档即可获得同一套行为。

## 2. 目标

1. **375–1440 全宽度可用**：所有非 Landing 页面无页面级横向滚动；内容不重叠、不裁切、不出现小于 12px 的正文。
2. **任务闭环手机可完成**：登录 → 领题 → 判分/仲裁 → 考试 → 我的记录，全流程在 375px 可操作，评分按钮不挤成竖排不可读。
3. **管理页手机可用**：表格在手机上转为卡片；固定列在窄屏禁用；弹窗近全屏；表单单列。
4. **一套断点**：工作台只允许 `640 / 960 / 1280` 三档边界，不再新增临时断点；用测试钉死。
5. **共享层一次改造，全站受益**：外壳、页头、筛选栏、表格、弹窗、任务壳、空/错态统一适配。
6. **可复制**：新增 `docs/ui/qj-ui-spec.md`（版本化活文档）+ 明确的复制文件清单与验收清单；姐妹项目不需要重新发明响应式规则。
7. **零后端变更**：不改路由路径、API、i18n key 结构、判定语义与数据口径。

## 3. 非目标

- 不重做 Landing（`LandingPage.vue` 与 `components/landing/*` 保持现状；只保证不因全局样式回归）。
- 不做原生 App、PWA 离线、手势导航、底部 Tab 栏。
- 不引入新的视觉语言：手机端仍是 QJ 的「边界优先、直角、等宽数字、蓝色只做交互」；不做圆角卡片皮肤、阴影堆叠或大圆角按钮。
- 不新增表格能力（排序、列显隐、虚拟滚动）；只做窄屏呈现。
- 不改桌面 ≥1280 的信息架构与视觉密度（允许为响应式抽出共享 class，但不改变观感）。
- 不做 SSR / 服务端断点判断。

## 4. 反目标

- **每页自己写一套 `@media` 和移动端卡片**：重复代码、断点继续漂移，姐妹项目无法复制。
- **用 `display:none` 隐藏手机上的关键数据**：表格列可以降级为卡片，不允许静默丢字段。
- **页面级横向滚动**：任何宽度下 `document.documentElement.scrollWidth > clientWidth` 都视为失败。
- **同时渲染桌面表格与移动卡片**：会造成重复焦点与重复可访问内容；只渲染当前形态。
- **靠缩小字号硬塞**：正文不小于 12px，正文行高不低于 1.5。
- **把弹窗改成全屏页面**：保持弹窗语义，只做近全屏与内部滚动。

## 5. 约束（沿用 QJ 现有 UI 思路）

- **视觉 token 不变**：`--bg / --surface / --surface-raised / --line / --text / --text-muted / --text-faint / --accent / --grade-*`、0 圆角、1px 边框、`--font-mono` 数字。
- **间距只用 4px 体系**：`--space-1/2/3/4/6/8/12`；新增布局 token 也必须是 4 的倍数。
- **桌面优先的 `max-width` 查询**（仓库现有约定），三档边界写为 `639 / 959 / 1279`；颜色、字体、圆角、动效沿用现有变量。
- **页面只从 `src/ui` 取控件**；本方案新增的共享行为（卡片表格、流体弹窗、媒体查询）必须放在 `src/ui` 或 `src/composables`，不得在页面里复制。
- **不新增运行时依赖**；只用 `window.matchMedia` 与 CSS。
- **i18n 只新增无障碍标签**（如「打开导航」「用户菜单」），不改现有 key 结构与文案。
- **测试沿用仓库约定**：Vitest + happy-dom；CSS 契约用源码读取断言，结构用挂载断言，`matchMedia` 用 mock；不引入截图测试。
- **Landing 例外**：Landing 已有 640/960/1024 断点，不在本次迁移范围；断点契约测试排除 `pages/LandingPage.vue` 与 `components/landing/*`。

## 6. 方案取舍

| 方案 | 内容 | 取舍 |
|---|---|---|
| **A 统一响应式层（选定）** | 断点/容器 token；`useMediaQuery`；外壳抽屉；共享组件一次适配；页面分批接入 | 前期组件改造量最大；但页面层改动小、全站一致、可复制到姐妹项目 |
| B 逐页修补 | 不动共享层，每页写 `@media` 与自定义移动结构 | 单页见效快；10+ 列表页重复卡片代码，断点继续漂移，无法复制 |
| C 双端分叉 | 桌面页面原样保留，另写移动端组件/路由 | 移动上限最高；DOM、样式、测试翻倍，后续功能改两处 |

**决策：A。** 全量手机优先的前提下，靠共享组件覆盖绝大多数页面，只对判分/仲裁/考试、轮次详情、复杂弹窗做页面级打磨。

## 7. 响应式契约

### 7.1 断点

工作台（非 Landing）只允许以下三档边界。CSS 用 `max-width` 写「边界减 1」，JS 用同一字符串。

| 档位 | 宽度 | CSS 查询 | JS 查询 | 含义 |
|---|---|---|---|---|
| Phone | `< 640` | `@media (max-width: 639px)` | `(max-width: 639px)` | 手机竖屏/横屏小屏；单列、卡片、近全屏弹窗 |
| Tablet | `640–959` | `@media (max-width: 959px)` | `(max-width: 959px)` | 平板竖屏/小窗；侧栏收进抽屉，表格保留横向滚动 |
| Laptop | `960–1279` | `@media (max-width: 1279px)` | `(max-width: 1279px)` | 小笔记本/平板横屏；侧栏收窄到 184px |
| Desktop | `≥ 1280` | 默认样式 | — | 当前桌面形态 |

规则：

- 三档之外不得新增 `max-width` 数值；`prefers-reduced-motion`、`pointer: coarse`、`hover: hover` 等功能性查询不受限。
- 组件特有断点必须写进本文档并说明原因；当前只有登录页在 `< 960` 收起双栏（双栏至少需要约 860px，取整到 960 这一档）。
- 边界值 640/960/1280 属于更大的档位；因此查询写 639/959/1279，避免与既有 959/960 不一致。

### 7.2 宽度与间距 token

新增到 `src/ui/tokens.css`：

```css
:root {
  /* content containers */
  --content-narrow: 860px;    /* 判分 / 仲裁 / 考试 / 403 */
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

实际内容宽（修复后）：

| 视口 | 侧栏 | 页面内边距 | 可用内容宽 |
|---|---|---|---|
| 375 | 0（抽屉） | 12 × 2 | 351 |
| 768 | 0（抽屉） | 16 × 2 | 736 |
| 960 | 184 | 16 × 2 | 744 |
| 1024 | 184 | 16 × 2 | 808 |
| 1280 | 220 | 24 × 2 | 1012 |
| 1440 | 220 | 24 × 2 | 1172 |

### 7.3 页面容器

新增全局 `src/ui/layout.css`（在 `tokens.css` 之后、`theme.css` 之前导入），只放布局基元，不放颜色：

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

- 所有页面根节点同时保留自己的页面 class（如 `.dashboard-page`）与 `.qj-page`，页面 class 只放该页特有样式。
- 现有 860 / 1120 / 1180 / 1280 字面量替换为 `var(--content-*)`；Queries / QuerySets / GoldenBank / Rounds 四个未设上限的页面补上 `--content-default`。
- 页面级内边距统一由 `.app-main { padding: var(--page-pad); }` 提供；页面内不再重复左右 padding（卡片/表格自身的内边距保留）。

### 7.4 字号与触摸

- 页面标题 `20px`，手机 `< 640` 降为 `18px`；副标题保持 `13px`（手机 `12px`）。
- 正文最小 `12px`，指标数字保持等宽 + `tabular-nums`。
- 手机端主操作与图标按钮最小触摸高度 `40px`；表格内文字按钮保持 `32px` 但不作为唯一入口（操作列同时提供卡片底部按钮）。
- 粘性提交条底部留 `max(var(--space-2), env(safe-area-inset-bottom))`。

## 8. 外壳（AppLayout）

### 8.1 宽度阶梯

| 宽度 | 侧栏 | 顶栏第一行 | 身份区 |
|---|---|---|---|
| ≥1280 | 220px 常驻 | 品牌 · 项目切换 280 · 新建（文字） · 主题 · Token · 姓名+邮箱 · 退出 | 完整 |
| 960–1279 | 184px 常驻 | 品牌 · 项目切换（流式，max 240） · 新建（文字） · 主题 · Token · 姓名 · 退出 | 邮箱隐藏 |
| 640–959 | 抽屉 | 汉堡 · 品牌 · 项目切换（流式，min 120） · 新建（图标） · 主题 · 头像菜单 | 头像菜单：身份 / Token / 退出 |
| <640 | 抽屉 | 第一行：汉堡 · 品牌 · 弹簧 · 主题 · 新建（图标） · 头像菜单；第二行：项目切换全宽 | 头像菜单：身份 / Token / 退出 |

- 顶栏高度：`≥640` 为 56px；`<640` 两行（48 + 44，含 4px 行距），由 CSS 覆盖 `--el-header-height` 为 `auto`。
- 汉堡按钮 `40×40`，带 `aria-label`、`aria-expanded`、`aria-controls`。
- 头像菜单用 `el-dropdown`：触发器显示姓名首字或用户图标，`aria-label` 为用户名；菜单项包含姓名/邮箱（只读信息）、API Token、退出。手机 `<640` 时 Token 与退出只出现在菜单里。
- 新建按钮在 `<960` 只显示 `+` 图标，`aria-label` 沿用 `layout.newEvaluation`。
- 主题切换在所有宽度保留在顶栏（28px 图标），不放进菜单。

### 8.2 抽屉导航

- `<960` 时侧栏 `display:none`，同一份 `buildNavSections` 结果渲染进 `el-drawer`：`direction="ltr"`、`size="280px"`、`max-width: 84vw`、`with-header="false"`。
- 抽屉内顶部放 `BrandLockup` 与关闭按钮，随后是分组菜单；底部放当前用户与退出（手机）。
- 打开状态 `navOpen`；路由变化、点击菜单项、按 Esc、切到 ≥960 时关闭。
- 抽屉只在 `isCompact` 时渲染（`v-if`），避免与桌面侧栏产生重复导航节点。
- 焦点管理交给 `el-drawer`（焦点陷阱）；关闭后焦点回到汉堡按钮。

### 8.3 主内容

- `.app-main { padding: var(--page-pad); }`。
- Demo banner 的负边距改为 `calc(-1 * var(--page-pad))`，并保留底部 `var(--space-4)`。
- 不移除 `el-main` 的滚动，但目标是任何页面都不需要页面级横向滚动。

## 9. 页面通用模式

### 9.1 页头与区块头

- `PageHeader`：`<640` 改为纵向（标题在上、操作在下）；操作区 `flex-wrap: wrap`，子按钮 `max-width: 100%`；标题 `18px`。
- `SectionHeader`：`<640` 同样纵向；操作区允许换行；筛选控件在窄屏全宽。
- 禁止在页面里给 `.page-header__actions` 写死宽度或 `flex-shrink: 0` 的覆盖。

### 9.2 筛选栏

- `FilterBar`：`<960` 已是纵向；`<640` 所有字段 `flex: 1 1 100%; width: 100%`。
- 用 `:deep()` 把日期范围、下拉、输入在 `<640` 设为 `width: 100%`，覆盖页面上的 `max-width: 280px` / `width: 220px` 等固定值。
- 批量操作按钮与筛选字段分行；按钮不换行成不可读的窄条。

### 9.3 表单

- 表单网格：`≥960` 两列；`<960` 单列。手机端 `label-position="top"`（现有页面大多已是 top）。
- 弹窗内表单同样单列；字段宽度 100%，不保留 160/220px 固定列。
- 数字输入、日期、下拉在 `<640` 全宽；`el-date-editor` 的 range 模式允许占满内容宽。

### 9.4 空态 / 错态 / 加载

- `EmptyState`：手机端图片/图标缩小，描述 `max-width: 100%`，操作按钮全宽。
- `ErrorState`：`<640` 纵向排列，重试按钮在主文案下方，不挤在右侧。
- 骨架屏保留布局；卡片模式下加载遮罩覆盖卡片容器。

### 9.5 标签页

- `AppTabs`：窄屏允许横向滚动，不换行；`el-tabs__nav-wrap` 的滚动箭头保留。
- 四个以内的标签在 375px 下必须可点；标签文字不截断成单字。

## 10. 数据展示

### 10.1 DataTable 卡片模式（核心）

`DataTable` 增加内置响应式呈现：

- `≥640`：现有 `el-table`；`<960` 自动禁用 `fixed` 列（`fixed` 在窄屏会吃掉滚动区）。
- `<640`：渲染卡片列表，不再渲染 `el-table`（避免重复焦点）。
- 卡片结构：

```
┌────────────────────────────────┐
│ 第一列标签                      │
│ 第一列值（14px/600，可换行）     │
│ ────────────────────────────── │
│ 标签 2            值 2          │
│ 标签 3            值 3          │
│ ────────────────────────────── │
│ [操作 1] [操作 2]               │
└────────────────────────────────┘
```

- 列定义新增可选的 `mobile` 元数据（不改变桌面列顺序与桌面呈现）：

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
```

- 卡片标题：优先 `mobile.primary`，否则取第一个未隐藏列；label 小字 + value 14px/600 大字。
- 其余字段按 `mobile.order` 升序，未设置者按声明顺序排在后面；label 固定 88px，value 自适应并 `overflow-wrap: anywhere`。
- 动作列：`mobile.action` 或 `fixed === "right"` 的列统一渲染到卡片底部操作区；点击操作区不触发行点击。桌面端不因手机动作需求新增固定列。
- 需要调整手机信息层级的页面用元数据声明，例如 MyRecords 的 `query_text` 设 `primary`、`reason` 排后；Performance 判定表的 `query_text` 设 `primary`，不把 `created_at` 顶成标题。桌面列数组保持原顺序。
- 自定义 `cell-*` 插槽在卡片中复用，保证状态标签、进度条、操作按钮与桌面一致。
- 空数据：卡片模式显示 `emptyText` 的空态块；加载遮罩共用。
- `rowClick` 在卡片上同样触发；操作按钮通过 `@click.stop` 隔离。
- 兼容性：`window.matchMedia` 不存在时（测试环境）按桌面处理，现有测试不改变。

### 10.2 表格策略

| 页面/组件 | 桌面 | 平板 640–959 | 手机 <640 |
|---|---|---|---|
| DataTable 页面（Members、Projects、Tokens、Queries、QuerySets、MyRecords、Performance、GoldenBank、SearchSources、LlmConfigs 校准、RoundReport、RoundCompare） | 现有表格 | 表格 + 禁用固定列 + 容器横向滚动 | 卡片 |
| Rounds | 迁移到 DataTable | 表格 | 卡片 |
| InvalidationQueue（选择 + 展开对比） | 现有表格 | 表格 + 横向滚动 | 自定义卡片：复选、查询/商品、原等级、变更字段、展开对比 |
| JudgmentDrilldown（嵌套判定） | 现有表格 | 表格 + 横向滚动 | 全屏弹窗 + 横向滚动表格（保留展开） |
| LlmConfigs 校准明细（多列 + 每档表） | 现有表格 | 横向滚动 | 横向滚动（弹窗内） |

- 平板宽度下表格外层加 `overflow-x: auto` 的滚动容器与 `min-width`，滚动条在容器底部可见；不以页面级滚动兜底。
- 手机卡片必须保留所有关键字段；只允许通过 `mobileHidden` 隐藏重复信息。
- 长文本默认换行，不使用 `white-space: nowrap`；数字/ID 用等宽并允许 `overflow-wrap: anywhere`。

### 10.3 指标与卡片网格

- 所有 `repeat(auto-fit, minmax(150px, 1fr))` 改为 `repeat(auto-fit, minmax(min(100%, 150px), 1fr))`，防止 375px 下最小宽度撑破容器。
- 手机端指标网格默认两列；`minmax(min(100%, 150px), 1fr)` 在容器不足约 312px 时自然降为单列，不新增 359px 断点。
- Roster 卡片（LLM）`<960` 单列；卡内指标 `<640` 两列，容器不足时由同一 `min()` 规则自然单列。
- 判分/仲裁/考试页的容器用 `--content-narrow`；手机端任务卡、评分、提交纵向排列。

## 11. 弹窗与浮层

### 11.1 AppDialog 统一流体宽度

- `AppDialog` 宽度规则：
  - `≥640`：`width: min(<调用方宽度>, calc(100vw - 32px))`。
  - `<640`：`width: calc(100vw - 16px)`；`top: 8px`；`max-height: calc(100dvh - 16px)`；内容区内部滚动。
- `AppDialog` 继续作为唯一弹窗入口；补齐 attrs/listeners 透传（`destroy-on-close`、`@closed`、`before-close` 等），保证迁移不丢行为。
- `AppDialog` 增加 `header` 插槽（转发到 `ElDialog` 的 `#header`），供 `JudgmentDrilldown` 保留「标题 + 轮次切换」的自定义头；默认仍渲染 `title`。
- 所有现有 `el-dialog` 调用点迁移到 `AppDialog`：
  - Members 440、Projects 420、ApiTokens 440/520、GoldenBank 520/520、RoundDetail fallback 480、QcPanel resample 480、QueryImport 560、RoundCreateWizard 640、SearchSources 680、QuerySetWizard 680、LlmConfigs 680/560/860、JudgmentDrilldown 84%、InvalidationQueue 480。
- `84%` 宽度在手机上同样走 `calc(100vw - 16px)`；桌面保持 `min(84%, calc(100vw - 32px))`。

### 11.2 复杂弹窗

- `RoundCreateWizard`：手机端近全屏；`el-steps` 保持 4 步但字号 12px，必要时横向滚动；模式卡 `<640` 单列；`el-descriptions :column="2"` 在手机改 1。
- `QuerySetWizardDialog`：步骤头允许换行/横向滚动；元数据网格单列；配额浮层宽度改 `min(320px, calc(100vw - 48px))`。
- `QueryImportDialog`：结果摘要三列改单列；预览表横向滚动。
- 抽屉与弹窗层级：`el-drawer` 与 `el-dialog` 均 teleport 到 body；打开抽屉时不叠弹窗；关闭后恢复焦点。

## 12. 任务页（判分 / 仲裁 / 考试）

- 容器 `--content-narrow`；手机端页面间距从 24 降到 16。
- `QueryProductCard`：`<640` 商品图与信息纵向堆叠；图片宽度 100%、高度上限 240px、`object-fit: contain`。
- `GradeScale`：4 列（≥960）→ 2 列（640–959）→ 1 列（<640）；按钮高度至少 64px。
- `GradingPanel` / `ArbitrationPage` 提交区：`<640` 粘性贴底（`position: sticky; bottom: 0`），背景 `var(--bg)`、上边框、底部安全区；提交按钮 `width: 100%`，不再使用 `min-width: 160px` 撑破容器。
- `TaskShell` 头部 `<640` 纵向：任务类型/进度一行，额外信息（快捷键提示等）下一行。
- 仲裁的 `judgments-grid`：`<640` 单列；640–959 保持两列（每列约 300px 可读）。
- 考试页：面板内边距 16px；结果分数 40px → 32px；开始按钮全宽。
- 键盘快捷键（0–3、Enter、Ctrl/Cmd+Enter）不变；手机端不依赖键盘也完整可操作。

## 13. 管理 / 配置页

- `LlmConfigs`：容器 `--content-wide`；roster `<960` 单列；校准明细弹窗手机近全屏；内部表格横向滚动。
- `SearchSources`：表格卡片化；编辑弹窗表单单列；连接测试结果块允许换行。
- `ApiTokens`：guide 两列 `<960` 单列；Token 明文 `overflow-wrap: anywhere`；创建/展示弹窗手机近全屏。
- `Members` / `Projects`：表格卡片化；邀请/编辑弹窗单列表单；角色标签换行。
- `GoldenBank`：表格卡片化；新建/编辑弹窗单列；长理由/属性换行。
- `Performance`：筛选全宽；四个报表表格手机卡片化；判定明细卡片保留来源、等级、理由、时间；CSV 下载按钮保持页头主操作。
- `Queries` / `QuerySets`：页头 3 个操作在 `<640` 换行；导入/抽样向导近全屏；查询集详情规格网格单列。
- `MyRecords`：状态筛选全宽；固定列在 <960 禁用；手机卡片按「查询 → 商品 → 状态 → 等级/来源 → 理由 → 时间」排列。

## 14. 认证与杂项

- `Login`：`<960` 收起为单列 440px；品牌区居中；面板 padding 24px；主题切换固定右上角不遮挡品牌。
- `Setup`：440px 卡片；`<640` 卡片 padding 24px（`var(--space-6)`）；品牌行允许换行。
- `Forbidden` / `ProjectEmpty`：`--content-narrow`，手机端 `el-result` / `el-empty` 图片缩小，操作全宽。
- `RoundRedirect`：无 UI，不改。

## 15. 可移植规范（给姐妹项目）

### 15.1 交付物

新增 `docs/ui/qj-ui-spec.md`，版本 `v1.1 · Responsive`，作为活文档维护。内容固定为：

1. 设计原则（边界优先、直角、等宽数字、蓝色只做交互）。
2. Tokens（颜色/间距/容器/外壳/触摸）。
3. 断点契约（640/960/1280，查询写 639/959/1279）。
4. 外壳行为（侧栏/抽屉/顶栏阶梯）。
5. 页面模板（`.qj-page` 三档 + 页头/筛选/表单/空错态）。
6. 数据展示（DataTable 卡片模式、固定列规则、宽表滚动）。
7. 浮层（AppDialog 流体宽度、复杂向导弹窗）。
8. 任务页模板（评分/仲裁/考试）。
9. 可访问性与触摸。
10. 测试契约与验收清单。
11. 复制步骤与「不要改」清单。
12. 变更记录。

### 15.2 复制文件清单

| 类别 | 文件 |
|---|---|
| tokens / 布局 | `src/ui/tokens.css`、`src/ui/layout.css`、`src/ui/theme.css` |
| 断点 | `src/composables/useMediaQuery.ts`、`src/ui/breakpoints.ts` |
| 外壳 | `src/components/AppLayout.vue`（品牌、项目切换、导航数据替换为项目自身） |
| 共享模式 | `src/ui/patterns/PageHeader.vue`、`SectionHeader.vue`、`FilterBar.vue`、`DataTable.vue`、`TaskShell.vue`、`EmptyState.vue`、`ErrorState.vue`、`MetricTile.vue` |
| 浮层 | `src/ui/primitives/AppDialog.vue` |
| 任务模式 | `GradingPanel.vue`、`GradeScale.vue`、`QueryProductCard.vue` |
| 文档 | `docs/ui/qj-ui-spec.md` |

### 15.3 复制时允许改 / 不允许改

- 允许改：品牌组件、导航数据源、路由、接口、页面业务组件。
- 不允许改：断点数值、`.qj-*` 类名、token 名、DataTable/AppDialog 的响应式 API、卡片模式行为。
- 若姐妹项目必须偏离规范，在 `docs/ui/qj-ui-spec.md` 的变更记录里加一条「项目差异」，并注明原因；不要静默改断点。

### 15.4 验收清单（复制后逐项打勾）

- [ ] 375 / 768 / 1024 / 1440 四档无页面级横向滚动。
- [ ] 侧栏在 <960 变为抽屉，路由切换自动关闭。
- [ ] 顶栏在 <640 为两行，项目切换不挤压其他操作。
- [ ] 所有列表在 <640 变为卡片，操作按钮可点，字段不丢。
- [ ] 所有弹窗在 375 不溢出，内容可滚动到底。
- [ ] 评分按钮在 375 单列、≥960 四列。
- [ ] 表单在 <960 单列。
- [ ] 触摸目标 ≥40px（主操作/图标按钮）。
- [ ] 深色与浅色主题在手机端对比度不退化。
- [ ] 现有测试全绿，构建通过。

## 16. 页面适配矩阵（QJ）

| 页面 | 容器 | 关键适配 | 表格 | 弹窗 |
|---|---|---|---|---|
| Dashboard | default | 焦点卡/轮次行 <960 堆叠；指标 2 列；入口卡 2 列起 | 无 | 无 |
| Rounds | default | 页头操作换行；卡片模式 | 迁移 DataTable | 无 |
| RoundDetail | wide | Hero 堆叠；Tabs 横滚；KPI 2 列；fetch meta 换行 | 子表卡片化 | fallback 480 流体 |
| Rating | narrow | 商品卡堆叠；评分 1 列；粘性提交 | 无 | 无 |
| Arbitration | narrow | 判定卡单列；评分 2→1；粘性提交 | 无 | 无 |
| Exam | narrow | 面板 16px；分数 32px；按钮全宽 | 无 | 无 |
| MyRecords | default | 筛选全宽；固定列 <960 禁用 | 卡片 | 无 |
| Queries | default | 页头 3 操作换行 | 卡片 | 导入 560 流体 |
| QuerySets | default | 规格网格单列；成员表卡片化 | 卡片 | 向导 680 近全屏 |
| GoldenBank | default | 页头 2 操作换行 | 卡片 | 520 流体 |
| Performance | default | 筛选全宽；报表四表卡片化 | 卡片 | 无 |
| SearchSources | default | 表单单列；测试结果换行 | 卡片 | 680 近全屏 |
| LlmConfigs | wide | roster 单列；指标 2 列 | 卡片（校准） | 680/560/860 近全屏 |
| Members | default | 角色标签换行 | 卡片 | 440 流体 |
| Projects | default | 行操作换行 | 卡片 | 420 流体 |
| ApiTokens | default | guide 单列；明文换行 | 卡片 | 440/520 流体 |
| Setup | form | 卡片 padding 20；品牌换行 | 无 | 无 |
| Login | form | <960 单列居中 | 无 | 无 |
| Forbidden | narrow | 结果图缩小 | 无 | 无 |
| ProjectEmpty | narrow | 空态图缩小 | 无 | 无 |
| RoundRedirect | — | 无 UI | 无 | 无 |

## 17. 实施批次

1. **基础层**：tokens、`layout.css`、`breakpoints.ts`、`useMediaQuery`、`main.ts` 导入；断点契约测试。
2. **外壳**：`AppLayout` 抽屉、顶栏阶梯、汉堡/头像菜单、demo banner、焦点与 aria。
3. **共享模式**：`PageHeader`、`SectionHeader`、`FilterBar`、`TaskShell`、`EmptyState`、`ErrorState`、`DataTable` 卡片模式、`MetricTile` 最小宽度、`AppTabs` 横滚。
4. **浮层**：`AppDialog` 流体宽度 + attrs 透传；迁移全部 `el-dialog` 调用点；向导手机布局。
5. **任务页**：Rating、Arbitration、Exam、GradingPanel、GradeScale、QueryProductCard。
6. **列表/报表**：Dashboard、Rounds、RoundDetail、Queries、QuerySets、MyRecords、Performance、GoldenBank。
7. **管理/配置**：Members、Projects、ApiTokens、SearchSources、LlmConfigs、InvalidationQueue、JudgmentDrilldown、QcPanel。
8. **认证/杂项**：Login、Setup、Forbidden、ProjectEmpty。
9. **文档与验收**：`docs/ui/qj-ui-spec.md`、四档视觉走查、`pnpm --filter web test`、`pnpm --filter web build`。

## 18. 测试与验收

### 18.1 自动化

- `src/ui/responsiveContract.test.ts`：扫描工作台 `.vue/.css`，断言 `@media (max-width: Npx)` 的 N ∈ {639, 959, 1279}（排除 Landing 与 landing 组件）；断言 `--content-*`、`--page-pad`、`--tap-*` 存在。
- `src/composables/useMediaQuery.test.ts`：mock `matchMedia`，断言初始值、change 事件、清理监听。
- `src/components/AppLayout.responsive.test.ts`：挂载外壳，mock 窄屏；点击汉堡打开抽屉、点击菜单/路由变化关闭；`aria-expanded` 正确；切到桌面时抽屉关闭。
- `src/ui/patterns/dataTableResponsive.test.ts`：mock 手机；断言渲染卡片、第一列标题、label/value、动作插槽、rowClick、`mobileHidden` 不渲染；桌面断言仍是 `el-table`。
- `src/ui/primitives/appDialogResponsive.test.ts`：手机宽度为 `calc(100vw - 16px)`；桌面为 `min(560px, calc(100vw - 32px))`；attrs/事件透传。
- 页面冒烟：对 Rating、Arbitration、Exam、Dashboard、Performance、Members、LlmConfigs 以 375px mock 挂载，断言无固定宽度弹窗、主操作存在、卡片/单列结构生效。
- 现有测试不得修改断言以迁就新布局（除非断言的是已废弃的桌面细节）；全部保持通过。

### 18.2 视觉走查

- 宽度：375 / 768 / 1024 / 1440。
- 页面：登录、Setup、Dashboard、Rounds、RoundDetail（4 个 Tab）、Rating、Arbitration、Exam、MyRecords、Queries、QuerySets、GoldenBank、Performance、SearchSources、LlmConfigs（含校准弹窗）、Members、Projects、ApiTokens、Forbidden、ProjectEmpty。
- 每档检查：无横向滚动、无重叠、弹窗可滚动到底、主操作可达、深/浅主题对比度。
- 任务页额外检查：评分按钮不换行成不可读窄条；粘性提交不遮挡内容；键盘快捷键仍工作。

### 18.3 提交门槛

- `pnpm --filter web test` 全绿。
- `pnpm --filter web build` 成功。
- 四档视觉走查清单全部打勾；发现的问题先修再提交。

## 19. 风险与对策

| 风险 | 对策 |
|---|---|
| DataTable 卡片模式与自定义插槽不兼容 | 卡片复用同一 `cell-*` 插槽；逐页视觉走查；快照式 DOM 测试 |
| 弹窗迁移到 AppDialog 丢 `@closed`/`before-close` 行为 | AppDialog 补齐 attrs/listeners 透传；每个调用点迁移后跑现有页面测试 |
| Element Plus 固定列在窄屏压住滚动区 | <960 统一禁用 `fixed`；卡片模式彻底不渲染表格 |
| 抽屉与弹窗层级/焦点冲突 | 抽屉打开时不叠弹窗；关闭恢复焦点；Esc 关闭 |
| 页面级横向滚动被某个子元素撑破 | 容器 `min-width: 0`；网格用 `minmax(min(100%, X), 1fr)`；走查 `scrollWidth` |
| 断点再次漂移 | 契约测试 + 文档变更记录；新增断点必须改 spec |
| 范围蔓延到视觉重做 | 本文档明确非目标；只加响应式行为，不改桌面视觉语言 |
| 姐妹项目复制后走样 | `docs/ui/qj-ui-spec.md` 的「不允许改」清单 + 验收清单 |

## 20. 已定的实现决策

- **侧栏收窄用 184px，不做图标栏**：现有导航没有图标，图标栏需要新增一套导航图标与 tooltip，属于 IA/视觉变更；184px 已能把 960px 视口的内容从 700px 提升到 744px，且保持文字导航可读。
- **卡片模式在 `<640` 启用，平板保留表格**：640–959 的内容宽 736px，六列表格可横向滚动；手机 351px 才必须卡片化。
- **所有弹窗统一走 AppDialog**：避免每个调用点各写一套 `min()`；这是姐妹项目最容易复制错的部分。
- **登录页在 `<960` 收起双栏**：双栏需要约 860px；取 960 这一档，避免新增 860 特例。
- **手机卡片层级用 `mobile` 元数据，不重排桌面列**：`primary` / `order` / `hidden` / `action` 只影响 `<640` 卡片；桌面列顺序、固定列与视觉不变。
- **动作列不靠新增固定列识别**：用 `mobile.action` 标记（默认回落 `fixed: "right"`），避免 ProjectManagement、RoundCompare、LlmConfigs 校准表为手机而改变桌面固定列行为。
- **不新增 359px 断点**：支持范围从 375 起；指标网格靠 `minmax(min(100%, X), 1fr)` 在容器不足时自然单列。
- **Landing 不改**：已有独立断点与测试；本次只保证全局 `layout.css` 不污染它。

## 21. Builder Check 决议

独立评审提出的 4 个问题均不影响产品方向，按「实现者/评审者可自行定案」处理：

| # | 问题 | 决议 |
|---|---|---|
| 1 | 卡片标题与字段顺序：第一列不一定是身份字段（MyRecords 以 status 开头，Performance 判定表以 created_at 开头） | 增加 `DataColumn.mobile` 元数据（`primary` / `order` / `hidden` / `action`）；桌面列顺序不动；页面用元数据声明手机层级 |
| 2 | 动作列不一定 `fixed: "right"`（Projects、RoundCompare、LlmConfigs 校准表） | 增加 `mobile.action` 标记；默认仍回落 `fixed: "right"`；不为手机新增桌面固定列 |
| 3 | `JudgmentDrilldown` 需要自定义 header（标题 + 轮次切换），AppDialog 没有 header 插槽 | `AppDialog` 增加 `header` 插槽并转发到 `ElDialog#header`；默认仍渲染 `title` |
| 4 | `<360px` 单列规则与三档断点契约冲突 | 删除该规则；指标网格用 `minmax(min(100%, X), 1fr)` 自然单列；契约仍只允许 639/959/1279 |

## 22. 变更记录

- 2026-12-09：初稿。确定 A 方案、640/960/1280 三档、四档容器、AppLayout 抽屉、DataTable 卡片模式、AppDialog 流体宽度、`docs/ui/qj-ui-spec.md` 复制规范。
- 2026-12-09：builder check 决议。补充 DataColumn `mobile` 元数据、AppDialog `header` 插槽；删除 359px 断点。
