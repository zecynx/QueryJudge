# QueryJudge 浅色主题与深色主按钮分级 设计（2026-12-07）

## 意图

QueryJudge 目前是深色单主题。用户需要两件事：

1. **一套可用的浅色主题**，覆盖 Landing、登录/Setup 与登录后应用，并与仓库里已有的浅色版 Logo 配套。
2. **收敛深色主题的主色亮度**：`#68A8FD` 作为文字、图标、细线、小标记时很好，但作为 primary 按钮的大块填充时过亮、刺眼。

浅色主题不是把深色简单反相。它继续沿用现有设计语言：纸面感、1px 线条组织信息、直角、紧凑、等宽数字，**颜色只表达交互/AI 与相关性/状态**。深色主色则拆成「文字蓝」与「填充蓝」两级：小面积保持品牌浅蓝，大面积改用更深的实心蓝。

由此得到两条硬规则：

1. **小面积用 `--accent`**：文字、图标、1px 线、4–6px 数据条、小标记、focus 环。
2. **所有实心交互填充用 `--accent-fill` + `--on-accent`**：primary 按钮、选中的 radio/radio-button/checkbox/switch、分页当前页、日期选择器选中日。这样浅蓝只留在“看得到但面积小”的位置，任何成块填充都不会再刺眼。

## 目标

- `html` 默认浅色；`html.dark` 为深色。两套主题共用同一套语义 token。
- 全站主题切换：App、Landing、Login、Setup 都能浅/深切换；首次访问跟随系统，手动选择持久化。
- 浅色主题使用浅色版 lockup（`#042262` + `#0267FE` + `#76A7FD`），深色主题使用深色版 lockup。
- 深色 primary 按钮改为 `--accent-fill: #2E6BE0` + 白字；`--accent: #68A8FD` 继续用于文字、图标、线条和小标记。
- 修正因主题切换暴露的语义前景色问题：grade 选中态、danger 按钮、warning 按钮不再依赖 `var(--bg)`。
- 核心文字/按钮/状态标签达到 WCAG AA（正文 ≥4.5:1）；实心交互控件与页面背景 ≥3:1；1px 纸面分隔线不按 UI 边界要求。
- tint/raised/hover 底上的文字使用 on-tint 强变体，不直接拿 base 色压在浅色底上。

## 非目标

- 不改后端、API、判定语义、路由、i18n 结构。
- 不做每页单独主题、主题编辑器、自定义 accent、色盲模式或高对比模式。
- 不改相关度 0–3 的含义；只换浅色主题下可读的色值。
- 不做 favicon 随主题切换；favicon 继续使用深色圆角 Q tile。
- 不做主题切换动画/View Transition；切换即时生效。
- 不重做页面布局。

## 反目标

- 浅色主题只是「黑底换白底」：纯白页面 + 纯黑字 + 霓虹蓝，失去纸面感。
- 大块按钮继续用浅蓝填充；或为了按钮把全站 accent 一起变深，破坏小面积品牌蓝。
- 组件里散落 `html.dark .xxx { color: #fff }` 这类局部补丁；主题必须走 token。
- 保留 `.dark-surface` 页面级主题作用域，导致公共页与 App 两套逻辑。
- 浅色下直接沿用深色 grade 色（黄/浅橙/浅绿在白底不可读）。
- 为了浅色主题改布局或信息架构。

## 关键事实（已侦查）

### 主题现状

- `packages/web/src/components/AppLayout.vue` 在挂载时给 `<html>` 加 `dark`，卸载时移除。
- `LandingPage.vue`、`LoginPage.vue`、`SetupPage.vue` 根节点硬编码 `.dark-surface`。
- `tokens.css` 的 `:root` 只有零散浅色值（`--paper/--ink/--line/--grade-*` 和 accent 兜底），缺 `--bg`、`--surface`、`--text`、`--accent-soft`、`--focus`、字体、间距、圆角。
- `theme.css` 的 Element Plus 映射全部包在 `html.dark, .dark-surface` 内；浅色下会回落到 Element Plus 默认灰蓝，而不是 QueryJudge 的纸面蓝。
- 公共页与 App 的主题路径不同：公共页靠页面级 class，App 靠 html class。Element Plus 弹层 teleport 到 body，页面级作用域天然覆盖不到。

### accent 的用法

- 全站 accent 都经 `var(--accent)` / `var(--accent-strong)` 引用，无组件级硬编码品牌蓝。
- 深色 `--accent: #68A8FD` 对 `#09090B` 的对比度 **8.16:1**，作为文字/线条完全没问题。
- primary 按钮目前用 `--el-color-primary` 作为整块背景，文字用 `var(--bg)`（近黑），形成大块高亮浅蓝；这就是刺眼来源。
- 大面积 accent 填充只有 Element Plus primary 按钮和 `FlowConsole.vue` 的 `.console-start` 假按钮；其余 `background: var(--accent)` 都是 4–6px 的数据条、圆点或小色块。
- 但 Element Plus 的**中小型实心选中态**也用 `--el-color-primary` 做填充：radio-button、checkbox、switch、分页当前页、日期选择器选中日。深色下这些位置是 `#68A8FD` 填充 + 白字/白勾（约 2.44:1），同样需要改用 `--accent-fill`。`AppPagination.vue` 还有一条 scoped 的 `.el-pager li.is-active { color: var(--accent) }`，会覆盖全局映射；必须同步改成 `--on-accent`。
- 浅色下 accent/status 文字压在各自的 8–12% tint 上时只有约 4.1–4.4:1；tint 上的文字必须使用 on-tint 强变体（`--accent-strong`/`--success-on-tint` 等），不能直接用 base 色。
- `--focus` 目前是半透明 accent，浅色约 1.66:1、深色约 2.46:1；本设计改为实心 accent，使焦点环达到 ≥3:1。Element Plus 按钮的 `--el-button-outline-color` 也会同步指向 `--focus`。
- `GradeScale.vue` 选中态、`LoginPage.vue` 的 0–3 色块、`AppButton.vue` 的 primary/danger 文字都用 `var(--bg)` 做前景色。浅色下 `--bg` 变浅，这些位置会出现白字压浅黄/浅橙的问题。

### 公共页的深色专用覆盖

- `LandingPage.vue` 在 `.landing` 上把 `--text-faint` 抬到 `#8b8b94`、`--grade-0` 抬到 `#9aa3ae`，因为 Landing 的 surface 比 App 更深。浅色主题不能继承这组深色覆盖。
- `landingTokens.test.ts` 目前断言这两个值必须存在；改造后要改成「仅深色作用域存在」。

### 浅色 Logo

- `packages/web/public/logo-lockup-light.svg` 已入库但无引用。
- 文件包含整张 `2172×724` 的白色底矩形，以及约 64KB 的 C2PA `<metadata>` 块。
- 图形实际 bbox 为 `225,210 1754×278`（设计文档 2026-12-07 logo-replace 已测量）。
- 直接放进浅色页面会出现白色矩形块；需要去掉整张白底、裁到图形 bbox、删除 metadata。字母内部的白色 counter path 保留。
- 白色 counter 在非纯白背景上只有约 1.07:1 的差异，肉眼几乎不可见，不会形成明显白块；品牌位主要在 `--surface` 白色面板上。

### Element Plus 事实

- 实际安装 Element Plus 2.14.8。
- primary 按钮样式由 `--el-button-bg-color / border / hover-bg / active-bg / text` 等变量驱动；hover 默认用 `--el-color-primary-light-3`。
- warning 填充按钮默认白字 + `--el-color-warning`（深色下 `#fbbf24`），白字对比不足；danger 的 hover 也默认走 `light-3`，浅色下会变浅粉。
- Element Plus 的 `dark/css-vars.css` 用 `html.dark` 定义变量，优先级高于 `:root`。因此自定义映射必须同时出现在 `html.dark` 作用域，否则深色会被 Element Plus 的默认深色变量覆盖。

### 测试现状

- `AppLayout.theme.test.ts` 断言 AppLayout 挂载/卸载时增删 `html.dark`。
- `authSetup.test.ts` 断言登录/Setup 根节点有 `.dark-surface`，并断言 token 文件里有 `html.dark, .dark-surface`。
- `brandLogo.test.ts` 断言 5 个触点直接引用 `/logo-lockup.svg`，并断言浅色 lockup「在浅色主题上线前不得被引用」。
- `landingTokens.test.ts` 断言 Landing 的深色专用 faint/grade-0 覆盖。
- `brandAccent.test.ts` 断言深色 accent 家族、浅色兜底与 Element Plus 蓝色阶。

以上测试都需要随主题模型一起更新，不能只改实现。

## 方案取舍

| 方案 | 内容 | 取舍 |
|---|---|---|
| **A 全站切换（选定）** | 全局 `html.dark`；两套 tokens；App/Landing/Login/Setup 共用；日/月切换；跟随系统 | 一致、可验证；需要改公共页与主题测试 |
| B 只做登录后 App | Landing/登录继续深色，App 内可浅色 | 改动小，但同一产品两套观感；浅色 Logo 在公共页无法使用 |
| C 只出 token/设计稿 | 不实现切换 | 最快，但用户无法实际使用浅色，也无法目检 |
| D 只跟随系统，无开关 | 用 `prefers-color-scheme` 自动切 | 无手动控制；用户已明确要「跟随系统 + 手动选择记住」 |

选择 A。B 会让「浅色主题」在产品里只完成一半；C/D 不满足可用性。

## 主题模型

### 作用域与切换

- `:root`：浅色主题变量（默认）。
- `html.dark`：深色主题覆盖。
- 删除 `.dark-surface` 的所有使用与选择器。
- 主题偏好：`light | dark`，存 `localStorage` key `qj-theme`。
- 首次访问：无存储值时按 `prefers-color-scheme` 解析；系统深色则深色，否则浅色。
- 用户点击切换后写入存储；之后不再跟随系统变化。
- 存储不可用（隐私模式）时静默回落到系统值，不阻塞页面。
- `index.html` 里加一段极小的内联脚本，在 CSS 前根据存储/系统设置 `html.dark`，避免首屏闪白/闪黑。`main.ts` 再调用 `initTheme()` 同步 Vue 状态。
- `useTheme()` 暴露 `theme`、`isDark`、`setTheme`、`toggleTheme`；`initTheme()` 幂等，并在系统主题变化且用户尚未手动选择时更新。
- `ThemeToggle.vue`：28×28 方形图标按钮，日/月图标，`aria-label`/`title` 使用 i18n；样式走 `--line`、`--surface-hover`、`--focus`。

### 浅色 tokens

| token | 值 | 用途 |
|---|---|---|
| `--bg` | `#FAFAF7` | 页面纸面 |
| `--surface` | `#FFFFFF` | 面板、卡片、表头主体、输入框 |
| `--surface-raised` | `#F4F4EF` | 嵌套面板、表格头、弹层、禁用底 |
| `--surface-hover` | `#EDEDE7` | hover / active 浅底 |
| `--overlay` | `rgba(26, 29, 33, 0.32)` | 弹窗遮罩 |
| `--line` | `#E3E4DE` | 常规 1px 线 |
| `--line-strong` | `#C9CCC5` | 次级按钮边框、装饰性强调线 |
| `--text` | `#1A1D21` | 主文字 |
| `--text-muted` | `#4F5763` | 正文辅助 |
| `--text-faint` | `#636C79` | 元信息、10–12px 标签 |
| `--accent` | `#0267FE` | 链接、图标、小标记、选中边框、focus 环 |
| `--accent-strong` | `#0252CC` | accent 文字 hover/active |
| `--accent-on-tint` | `#0252CC` | tint/raised 底上的 accent 文字 |
| `--accent-fill` | `#0267FE` | 大块 primary 填充 |
| `--accent-fill-hover` | `#0252CC` | primary hover |
| `--accent-fill-active` | `#013E9E` | primary active |
| `--on-accent` | `#FFFFFF` | 填充上的文字 |
| `--accent-soft` | `rgba(2, 103, 254, 0.08)` | 选中卡片、状态底、demo 横幅 |
| `--focus` | `#0267FE` | 焦点环（实心，≥3:1） |
| `--success` | `#15803D` | 成功文字/边框 |
| `--success-on-tint` | `#166534` | success tint 上的文字 |
| `--warning` | `#B45309` | 警告文字/边框 |
| `--warning-on-tint` | `#92400E` | warning tint 上的文字 |
| `--danger` | `#BE123C` | 危险文字/边框 |
| `--danger-on-tint` | `#BE123C` | danger tint 上的文字（5.48:1） |
| `--info` | `#64748B` | 中性信息文字 |
| `--info-on-tint` | `#475569` | info tint 上的文字 |
| `--danger-fill` | `#BE123C` | danger 按钮填充 |
| `--danger-fill-hover` | `#A30F33` | danger hover |
| `--danger-fill-active` | `#8A0C2B` | danger active |
| `--on-danger` | `#FFFFFF` | danger 填充文字 |
| `--warning-fill` | `#B45309` | warning 按钮填充 |
| `--warning-fill-hover` | `#92400E` | warning hover |
| `--warning-fill-active` | `#78350F` | warning active |
| `--on-warning` | `#FFFFFF` | warning 填充文字 |
| `--grade-0` | `#6B7280` | 相关度 0 |
| `--grade-1` | `#C2410C` | 相关度 1 |
| `--grade-2` | `#A16207` | 相关度 2 |
| `--grade-3` | `#15803D` | 相关度 3 |
| `--on-grade` | `#FFFFFF` | 选中 grade 色块文字 |

字体、间距、圆角、动效从 `html.dark` 移到 `:root` 公共段：`--font-sans`、`--font-mono`、`--space-1..12`、`--radius: 0`、`--motion`。`--paper/--ink/--ink-soft` 作为 legacy alias 映射到 light tokens。

### 深色 tokens

保留现有值；新增/调整如下：

| token | 值 | 说明 |
|---|---|---|
| `--accent` | `#68A8FD` | 不变；文字/图标/线条/小标记 |
| `--accent-strong` | `#4593F2` | 不变 |
| `--accent-fill` | `#2E6BE0` | 新增；大块 primary 填充 |
| `--accent-fill-hover` | `#3370E6` | 新增 |
| `--accent-fill-active` | `#2A63D4` | 新增 |
| `--on-accent` | `#FFFFFF` | 新增；填充白字 |
| `--accent-soft` | `rgba(104, 168, 253, 0.12)` | 不变 |
| `--focus` | `#68A8FD` | 实心焦点环（≥3:1） |
| `--accent-on-tint` | `#68A8FD` | 深色 tint 上已有 6.48:1 |
| `--success-on-tint` | `#4ADE80` | 深色 tint 上已有 9.04:1 |
| `--warning-on-tint` | `#FBBF24` | 深色 tint 上已有 9.46:1 |
| `--danger-on-tint` | `#FB7185` | 深色 tint 上已有 6.16:1 |
| `--info-on-tint` | `#A1A1AA` | 深色 tint 上已有 6.41:1 |
| `--danger-fill` | `#FB7185` | 新增（沿用 `--danger`） |
| `--danger-fill-hover` | `#FC8A9B` | 新增 |
| `--danger-fill-active` | `#F85D75` | 新增 |
| `--on-danger` | `#09090B` | 近黑字，沿用当前观感 |
| `--warning-fill` | `#FBBF24` | 新增（沿用 `--warning`） |
| `--warning-fill-hover` | `#FCD34D` | 新增 |
| `--warning-fill-active` | `#F59E0B` | 新增 |
| `--on-warning` | `#09090B` | 修正 warning 按钮白字压黄 |
| `--on-grade` | `#09090B` | 选中 grade 色块近黑字 |

其余 surface/line/text/status/grade 保持 2026-12-07 accent-blue 设计的值。

### 对比度验证（WCAG）

浅色：

| 组合 | 比值 |
|---|---|
| `#1A1D21` on `#FAFAF7` | 16.17 |
| `#4F5763` on `#FAFAF7` | 6.98 |
| `#636C79` on `#FAFAF7` | 5.08 |
| `#0267FE` on `#FFFFFF` | 4.80 |
| `#FFFFFF` on `#0267FE`（primary） | 4.80 |
| `#FFFFFF` on `#0252CC`（primary hover） | 6.82 |
| `#FFFFFF` on `#BE123C`（danger） | 6.29 |
| `#FFFFFF` on `#B45309`（warning） | 5.02 |
| `#FFFFFF` on grade 0/1/2/3 | 4.83 / 5.18 / 4.92 / 5.02 |
| `#0252CC` on 8% accent-soft | 6.01 |
| `#166534` on 8% success tint | 6.33 |
| `#92400E` on 8% warning tint | 6.28 |
| `#475569` on 8% info tint | 6.70 |
| `#0267FE` on `#FFFFFF`（focus 环） | 4.80 |

深色：

| 组合 | 比值 |
|---|---|
| `#68A8FD` on `#09090B` | 8.16 |
| `#FFFFFF` on `#2E6BE0`（primary） | 4.89 |
| `#2E6BE0` on `#09090B`（按钮 vs 背景） | 4.07 |
| `#FFFFFF` on `#3370E6`（primary hover） | 4.56 |
| `#FFFFFF` on `#2A63D4`（primary active） | 5.48 |
| `#09090B` on `#FB7185`（danger） | 7.39 |
| `#09090B` on `#FBBF24`（warning） | 11.92 |
| `#68A8FD` on 12% accent tint | 6.48 |

说明：
- 深色 grade-0 选中态仍沿用现状（`#71717A` + 近黑字约 4.12:1），本次不扩大改动；浅色 grade 全部用白字并达标。
- `--line`/`--line-strong` 是纸面分隔线/次级边框，不按 3:1 的 UI 边界处理；填充按钮、开关、选中控件等实心边界按 ≥3:1 验证。
- 焦点环改为实心 `--accent`，浅色 4.80:1、深色 8.16:1，满足非文本对比度。

## Element Plus 映射

`theme.css` 重构为：

1. **共享映射**放在 `:root, html.dark`：
   - `--el-color-primary: var(--accent)`
   - `--el-color-primary-dark-2: var(--accent-strong)`
   - `--el-color-success/warning/danger/info` → 语义 token
   - `--el-bg-color / page / overlay`、文字、填充、边框、表格、弹窗、popover
   - 圆角 0、阴影 none
   - `.el-button { --el-button-outline-color: var(--focus) }`（Element Plus 在类型类上设置了该变量，必须在按钮层覆盖）
   - 选择器同时包含 `html.dark`，以覆盖 Element Plus 自带的深色变量。
2. **主题专属浅色阶**：
   - `:root`：`light-3 #93c5fd`、`light-5 #bfdbfe`、`light-7 #dbeafe`、`light-8 #eff6ff`、`light-9 #f0f7ff`。
   - `html.dark`：保留现有浅蓝色阶；`light-9: var(--accent-soft)`。
3. **填充按钮语义**（不改变 `--el-color-primary` 的链接/文字用途）：
   - `.el-button--primary:not(.is-text):not(.is-link):not(.is-plain)` 使用 `--accent-fill` / hover / active / `--on-accent`。
   - `.el-button--danger:not(...)` 使用 `--danger-fill` / hover / active / `--on-danger`。
   - `.el-button--warning:not(...)` 使用 `--warning-fill` / hover / active / `--on-warning`。
   - primary/danger/warning 的 disabled 统一为 `--surface-hover` 底、`--line` 边、`--text-faint` 字。
4. **实心选中态统一改用填充蓝**：
   - 这些变量在 Element Plus 中可能挂在组件类上，覆盖要写在 `.el-radio-button` / `.el-checkbox` / `.el-switch` / `.el-pager` / `.el-picker-panel` 作用域，不能只写 `:root`。
   - `--el-radio-button-checked-bg-color/border-color` → `--accent-fill`；`--el-radio-button-checked-text-color` → `--on-accent`。
   - `.el-radio__input.is-checked .el-radio__inner` 的边框/背景 → `--accent-fill`；内点保持白色。
   - `--el-checkbox-checked-bg-color` / `checked-input-border-color` → `--accent-fill`；`checked-icon-color` → `--on-accent`。
   - `--el-switch-on-color` → `--accent-fill`。
   - `.el-pager li.is-active` → `--accent-fill` 底 + `--on-accent` 字。
   - `--el-datepicker-active-color` → `--accent-fill`（选中日文字为白色）。
5. **tint 上的文字使用 on-tint 强变体**：
   - `StatusBadge`、`ModeCard` 的“已选”、demo banner、Login 的 setup link 改用 `--accent-on-tint`/对应状态 on-tint。
   - Element Plus 默认 `el-alert`、`el-message`、light effect `el-tag`、`el-select` 选中项，以及 primary text / link 按钮 hover 的文字，在 `theme.css` 中映射到 on-tint 变体；`AppAlert` 的标题/描述已用 `--text`/`--text-muted`，不受影响。
   - 深色 on-tint 与 base 相同，浅色用更深的值。
6. **状态浅底**用 `color-mix` 从语义色派生，避免深色专用 rgba 写死：
   - `--el-color-success-light-8/9`、warning、danger、info 同理。
   - 现有代码已使用 `color-mix`（`GradeScale.vue`），目标浏览器支持。

`tokens.css` 不再重复 Element Plus 变量，避免两处维护。

## 主题切换与组件

### 新增

- `packages/web/src/composables/useTheme.ts`：主题状态、初始化、系统监听、持久化。
- `packages/web/src/components/ThemeToggle.vue`：日/月切换按钮。
- `packages/web/src/components/BrandLockup.vue`：双 logo 切换。

### `BrandLockup.vue`

- props：`width: number`、`height: number`、`alt?: string`（默认 `QueryJudge`）。
- 同时渲染：
  - `/logo-lockup.svg`（深色）
  - `/logo-lockup-light.svg`（浅色）
- CSS：
  - 默认显示浅色版（`html:not(.dark)`）。
  - `html.dark` 显示深色版。
- 用 CSS 而非 JS 切图：主题切换即时，不依赖 store 初始化顺序，也不会闪 logo。
- 隐藏的那张用 `display: none`，不会进入无障碍树。
- 5 个触点尺寸保持：Landing nav 108×17、footer 76×12、Login 191×30、Setup 108×17、AppHeader 102×16。

### `ThemeToggle.vue`

- 28×28，方形，透明底，`1px solid var(--line)`，hover `--surface-hover` + `--line-strong`，focus 用 `--focus`。
- 图标：深色显示月亮，浅色显示太阳；`aria-label` 说明点击后切换到的主题。
- 放置：
  - AppHeader：token 按钮之前。
  - Landing nav：`.nav-actions` 末尾。
  - Login/Setup：页面右上角固定 `.auth-theme-toggle`；两个页面顶部留出安全距离，避免与品牌/卡片重叠。

### 页面/组件修改

| 文件 | 改动 |
|---|---|
| `src/ui/tokens.css` | 重写为 `:root` 浅色 + `html.dark` 深色；补全 surface/text/accent/status/grade；公共字体/间距/圆角；新增 fill/on-*/on-tint token |
| `src/ui/theme.css` | 共享映射 + 两套浅色阶；填充按钮/选中控件/禁用态；tint 文字映射；状态浅底 color-mix；focus outline；移除 `.dark-surface` |
| `src/main.ts` | 挂载前 `initTheme()` |
| `index.html` | 首屏主题内联脚本 |
| `src/components/AppLayout.vue` | 删除 onMounted/onBeforeUnmount 的 dark class 增删；加 ThemeToggle；BrandLockup；demo banner 文字改 `--accent-on-tint` |
| `src/pages/LandingPage.vue` | 去掉 `dark-surface`；BrandLockup；nav 加 ThemeToggle；深色专用 faint/grade-0 覆盖改为 `html.dark` 作用域 |
| `src/pages/LoginPage.vue` | 去掉 `dark-surface`；BrandLockup；加 ThemeToggle；0–3 色块文字改 `--on-grade`；setup link 改 `--accent-on-tint` |
| `src/pages/SetupPage.vue` | 去掉 `dark-surface`；BrandLockup；加 ThemeToggle |
| `src/ui/primitives/AppButton.vue` | primary/danger 文字改 `--on-accent` / `--on-danger` |
| `src/ui/primitives/AppCheckbox.vue` | 选中底/边框改 `--accent-fill`，勾选色改 `--on-accent` |
| `src/ui/primitives/AppSwitch.vue` | `--el-switch-on-color` 改 `--accent-fill` |
| `src/ui/primitives/AppDatePicker.vue` | `--el-datepicker-active-color` 改 `--accent-fill` |
| `src/ui/primitives/AppPagination.vue` | 现有 scoped `.el-pager li.is-active` 改为 `--accent-fill` 底 + `--on-accent` 字 |
| `src/ui/patterns/StatusBadge.vue` | accent/success/warning/danger 文字改对应 on-tint |
| `src/ui/patterns/ModeCard.vue` | “已选”文字改 `--accent-on-tint` |
| `src/ui/patterns/GradeScale.vue` | 选中态文字改 `--on-grade` |
| `src/components/landing/FlowConsole.vue` | `.console-start` 改 `--accent-fill` / `--on-accent` |
| `src/components/RoundCreateWizard.vue` | 两处 `#909399` → `var(--text-muted)` |
| `src/pages/ProjectEmptyPage.vue` | `#909399` → `var(--text-muted)` |
| `src/pages/ForbiddenPage.vue` | `#909399` → `var(--text-muted)` |
| `src/pages/LlmConfigsPage.vue` | `rgba(248,113,113,0.12)` → `color-mix(in srgb, var(--danger) 12%, transparent)` |
| `src/locales/zh-CN.ts` | 新增 `theme.toLight` / `theme.toDark` |

不改：路由、API、stores、判定逻辑、favicon、页面布局。

## 浅色 Logo 资产处理

对 `packages/web/public/logo-lockup-light.svg`：

1. 删除 `<metadata>` 整块（C2PA 元数据，不参与渲染）。
2. 删除整张白底 path：`M0 0L2172 0L2172 724L0 724L0 0Z`。
3. `viewBox` 裁到 `225 210 1754 278`；`width`/`height` 设为 `1754`/`278` 或省略，由 `<img>` 尺寸控制。
4. 保留 `#042262`、`#0267FE` 与导出文件中的第三蓝 `#76A7FD`（Q 内弧的浅蓝），保留字母内部白色 counter；不把 `#76A7FD` 归一成 `#0267FE`。
5. 文件从 ~64KB 降到 ~11KB。

`logo-lockup.svg`（深色）和 `logo.svg`（favicon）不动。

## 测试

### 更新

- `src/components/AppLayout.theme.test.ts`：改为断言「AppLayout 不再增删 html.dark」+ 渲染 ThemeToggle。
- `src/pages/authSetup.test.ts`：去掉 `.dark-surface` 断言与 `html.dark, .dark-surface` 正则；改为断言 light/dark token 作用域、ThemeToggle 存在、无直接 Element Plus 导入。
- `src/pages/brandLogo.test.ts`：改为断言 BrandLockup 双源；5 个触点使用组件；浅色资产已裁切/无 metadata/无整张白底，并保留 `#042262`/`#0267FE`/`#76A7FD`；不再断言「浅色 lockup 不可引用」。
- `src/components/landing/landingTokens.test.ts`：断言 faint/grade-0 覆盖只在 `html.dark`；浅色 token 在白色 surface 上 ≥4.5。
- `src/ui/brandAccent.test.ts`：保留深色 `#68A8FD`/`#4593F2` 断言；新增浅色 `#0267FE`/`#0252CC`、fill 家族、on-*、on-tint 断言。
- `src/ui/theme.css` 相关断言：填充按钮选择器、radio/checkbox/switch/pagination/datepicker 映射、focus outline、tint 文字覆盖。

### 新增

- `src/composables/useTheme.test.ts`：
  - 无存储时按系统值解析（mock `matchMedia`）。
  - 有存储时优先存储。
  - `setTheme` / `toggleTheme` 更新 html class 与 localStorage。
  - `initTheme` 幂等。
- `src/ui/themeContrast.test.ts`：
  - 浅色 text/muted/faint/accent 对 surface/bg 的对比。
  - 浅色/深色填充按钮与 on-* 的对比。
  - 浅色 on-tint 文字对 tint 底的对比（accent/success/warning/info）。
  - 浅色 grade 色对白字、白底文字的对比。
  - focus ring 对 surface 的对比 ≥3:1。
- `src/components/ThemeToggle.test.ts`：点击后 html class、localStorage、aria-label 同步变化。

### 手动检查

- 浅色/深色各走一遍：Landing、Login、Setup、AppHeader、侧栏、表格、输入、下拉、弹窗、消息、分页、checkbox/switch、radio/radio-button、日期选择器、grade 选择、primary/danger/warning 按钮。
- 重点检查 tint 文字：demo banner、StatusBadge、ModeCard “已选”、Login setup link、el-alert/el-message/el-tag、el-select 选中项、text/link 按钮 hover。
- 重点检查实心选中态：radio-button、checkbox、switch、分页当前页、日期选中日。
- 窄屏（<640px）看 Landing nav 与 Login/Setup 右上角按钮是否遮挡内容。
- 切换主题时 logo、Element Plus 弹层、表格、焦点环同步变化。
- 刷新后主题保持；清除 localStorage 后回到系统值。

## 风险与对策

| 风险 | 对策 |
|---|---|
| 浅色主题暴露旧页面硬编码浅灰 | 已定位 `#909399` 三处与一处红色 rgba；全部改语义 token；测试/目检补漏 |
| Element Plus 深色变量优先级覆盖自定义映射 | 共享映射选择器写成 `:root, html.dark`，并在 `html.dark` 保留浅色阶覆盖 |
| 首屏闪白/闪黑 | index.html 内联脚本，在 CSS 前设置 html.dark |
| 浅色 logo 白底/counter 穿帮 | 删整张白底、裁 bbox；品牌位在白色 surface；目检 |
| Login/Setup 主题按钮遮挡 | 固定右上角 + 页面顶部安全距离；窄屏目检 |
| 主题切换测试依赖 happy-dom 的 matchMedia | useTheme 对 `matchMedia` 缺失回退浅色；测试用可控 mock |
| 深色 primary 文字从近黑改白 | 用 4.89:1 的 `#2E6BE0`；hover/active 也全部验证；目检 |
| 只改 primary 导致 warning/danger hover 仍用 light-3 | 三组填充按钮统一接管 hover/active/disabled |
| 浅色 tint 文字对比不足 | 引入 on-tint 强变体；StatusBadge/ModeCard/banner/tag/alert/message 统一改用 |
| 只改按钮，radio/checkbox/switch/日期/分页仍用浅蓝填充 | 实心选中态统一映射到 `--accent-fill` + `--on-accent` |
| 1px 线条达不到 3:1 被误判为缺陷 | 文档明确线条是纸面分隔线，不按 UI 边界要求；实心控件边界单独验证 |

## 验收指标

- 仓库中不再有 `.dark-surface` 引用。
- `:root` 默认浅色、`html.dark` 深色；两套主题都覆盖 Landing/Login/Setup/App。
- 首次访问跟随系统；手动切换后刷新保持。
- 浅色主题使用浅色 lockup，深色主题使用深色 lockup；5 个触点尺寸不变。
- 深色 primary 按钮填充为 `#2E6BE0`，小面积 accent 仍为 `#68A8FD`；实心选中态（radio/checkbox/switch/分页/日期）也走填充蓝。
- 浅色 primary 按钮为 `#0267FE` + 白字；danger/warning 填充按钮各有语义前景色。
- 浅色 tint 上的 accent/status 文字使用 on-tint 强变体；StatusBadge、ModeCard、demo banner、tag/alert/message 不出现低对比。
- 核心文字/按钮对比达标：正文 ≥4.5:1；实心控件与页面 ≥3:1；焦点环 ≥3:1；1px 分隔线作为装饰线不纳入 3:1。
- `pnpm --filter web test` 全绿；`pnpm --filter web build` 成功。
- 目检浅/深两套主题无白块 logo、无浅底白字、无深底深字。

## 构建方式（我的决定）

- 遵循现有工作流：直接在主仓 main 分支实施，不另开长期分支。
- 先落设计文档并提交；实现按 TDD 先写失败测试，再改 token/组件。
- 实现完成后起 Vite 预览，交用户目检浅色/深色；用户确认后再推送 origin。
- 不新增依赖；`color-mix` 已在现有代码使用，不引入 polyfill。
- 设计文档与本设计中的色值逐字执行，不自行微调；如需调整先改文档。
