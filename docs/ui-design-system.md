# QueryJudge UI 设计规范（Product-Grade Design System）

> 本文档描述 QueryJudge 当前**已实现**的设计基线，不是冻结的像素合同。`packages/web/src/ui/tokens.css` 是色值、圆角、间距的唯一来源；本文档跟随最终设计更新。

---

## 0. 硬规则与软规则

### 硬规则（不可为了“守文档”而放宽）

- 普通正文/按钮文字对比度 ≥ 4.5:1；焦点环、图标等非文本边界 ≥ 3:1。
- 所有可点击控件在触屏下至少 `--tap-min`（36px）。
- 前端文案一律走 `packages/web/src/locales/zh-CN.ts`，不在 `.vue` 里硬编码。
- 颜色、圆角、间距、动效一律使用 token；不在页面里写裸色值。
- 行为改动遵循 TDD；提交前 `pnpm --filter web test`、`pnpm --filter web build`、`pnpm --filter web check:ui-imports` 全绿。
- 品牌蓝变更必须同时更新 token、logo、品牌测试和本文档。

### 软规则（有明确设计理由时可调整，并同步本文档）

- 具体像素值（例如导航 36px 高度、10px 横向内边距）是当前密度选择，不是永恒真理。
- 同一个 action bar 里“一个 secondary 主操作 + 若干 ghost 链接”是允许的；只要同屏只有一个实心主按钮。
- 进度条、圆点、小徽章可以使用 `--radius-full` 或 `--radius-xs`，不强行统一成 8px。
- 顶栏图标的边框、hover 表现可以按控件语义微调，但同一区域的视觉重量要一致。

---

## 1. 产品定位与标杆参照

QueryJudge 是**搜索相关性评测与 AI 评分校准工作台**，核心用户高频穿梭于「运行台监控」「轮次与报告分析」「AI 评分员校准」「人工标注与盲仲裁」四个场景。

| 参照产品 | 借鉴维度 | 在 QueryJudge 中的落地 |
| :--- | :--- | :--- |
| **Linear** | 极简克制的单强调色、高密度紧凑侧边栏、发丝线边框、等宽数字对齐 | 侧边栏 36px 行高、卡片 `1px solid var(--line)`、KPI 统一 `tabular-nums`、同屏只保留一个实心主按钮 |
| **Vercel** | 精准的明暗双主题层级 | 当前 Light `#F7F8FA/#FFFFFF`，Dark `#0B0D11/#12151B/#191D26`；均通过 `themeContrast.test.ts` |
| **Scale AI / Label Studio** | 标注/仲裁台的人机工程学、键盘快捷键暗示、信息零冗余 | 仲裁评分卡去除重复数字前缀、属性列表去掉空表头、强化选中态与禁用态 |

当前品牌蓝为 **`#2563EB`（Light）/ `#60A5FA`（Dark 文本）**，logo 资产同步使用这两个颜色。

---

## 2. 本轮已修复的审计问题

1. **圆角体系分裂**：已引入 `--radius-xs/sm/md/full`，并铺到按钮、输入、弹窗、表格、卡片、徽章、进度条；组件样式里不再出现 `border-radius: 0`。
2. **暗色侧边栏激活态**：激活项使用 `--accent-soft` 背景、`--accent-on-tint` 文字、600 字重和 2px 内嵌强调线。
3. **侧边栏密度**：导航行高回到 36px（`--nav-item-height`），满足 36px 触控下限；分组标题保持紧凑。
4. **主按钮层级**：LlmConfigs 卡片内“校准”降为 secondary；同屏只保留页面级主操作。
5. **表格裁切与加载态重叠**：校准记录列宽已压缩；`DataTable` 在 `loading` 时不再渲染空状态（桌面与手机卡片模式均生效）。
6. **工作台与详情页微交互**：
   - 仲裁评分卡去掉重复数字前缀；属性列表不再有空“属性”表头。
   - Dashboard 第 4 张指标卡补齐提示文案，并走 locale。
   - RoundDetail H1 使用具体轮次名；副标题去工程内部口径。

---

## 3. 核心设计规范

### 3.1 色彩与对比度（保持 WCAG AA）

**Token 是唯一色值来源**，页面组件禁止硬编码十六进制色值。

- **Surface 层级**
  - Light：`--bg: #F7F8FA`（画布）→ `--surface: #FFFFFF`（卡片/顶栏/侧栏）→ `--surface-raised: #F1F3F6`（表头/次级容器）→ `--surface-hover: #E8ECF2`
  - Dark：`--bg: #0B0D11` → `--surface: #12151B` → `--surface-raised: #191D26` → `--surface-hover: #222733`
- **品牌蓝**：Light `--accent: #2563EB`、`--accent-fill: #2563EB`；Dark `--accent: #60A5FA`、`--accent-fill: #2563EB`。Dark 实心按钮 hover 使用 `#1D4ED8`，保证白字 >= 4.5:1。
- **语义色**：Success / Warning / Danger / Info 与 Grade 0–3 仅用于状态与相关性等级表达。
  - Warning 的**文字**使用 `--warning-on-tint`（Light `#C2410C`）；`--warning` 本身用于 tint/边框/填充。
  - GradeBadge 使用中性文字 + 等级色 tint/border，避免 11px 文字落在低对比 tint 上。

### 3.2 形状锁定（Shape Lock）

| Token | 值 | 适用元素 |
| :--- | :--- | :--- |
| `--radius-xs` | `4px` | `GradeBadge`、`StatusBadge`、`el-tag`、快捷键角标、紧凑型内联标签 |
| `--radius-sm` / `--radius` | `6px` | 按钮、输入框、下拉框、侧边栏菜单项、顶栏图标按钮、评分卡 |
| `--radius-md` | `8px` | 内容卡片、数据表格容器、弹窗、提示条、仲裁面板、judgment card |
| `--radius-full` | `9999px` | 状态圆点、圆形徽章、进度条轨道/填充、开关 |

页面里不再新增裸 `2px` / `4px` 圆角；需要小圆角时使用 `--radius-xs`。

### 3.3 排版与等宽数字

- 字体：无衬线 `--font-sans`（Inter、PingFang SC）；等宽 `--font-mono`（IBM Plex Mono）。
- 所有 KPI、准确率、Kappa、ECE、进度计数、时间戳启用 `font-variant-numeric: tabular-nums`。
- 字号层级：
  - Page H1：`20px` / `600` / `letter-spacing: -0.01em`
  - Section H2：`15px` / `600`
  - 正文/表单标签：`13px–14px` / `400–500`
  - 辅助说明/表头：`12px` / `500`
  - 微型徽章/分组标题：`11px` / `600`

### 3.4 导航与壳层

- **壳层**：`100dvh` 固定壳层（`100vh` fallback），侧栏与主区各自滚动；`.app-main` 是主滚动容器，路由切换时重置到顶部。
- **侧边栏**
  - 导航项高度 `--nav-item-height: 36px`（触控下限，必须使用 token）。
  - 左右内边距 `10px`、外侧横向留白 `10px`、圆角 `--radius-sm`。
  - 分组标题：`11px` / `600` / `padding: 4px 16px 6px`。
  - 激活态：`background: var(--accent-soft)`、`color: var(--accent-on-tint)`、`font-weight: 600`、`box-shadow: inset 2px 0 0 var(--accent)`。
- **顶栏控件**：`ThemeToggle`、`header-token-button`、`.user-menu`、`.nav-toggle` 统一使用 `--radius-sm` 圆角与 `1px solid var(--line)` 边框；触控尺寸 40px。

### 3.5 按钮层级

- **同屏主按钮唯一性**：实心 `primary` 只给当前上下文最核心的创建/提交动作。
- **卡片/列表内操作**：高频操作使用 `secondary`（描边）或 `ghost`（轻量）。允许“一个 secondary + 若干 ghost 链接”的组合，例如 Dashboard 焦点卡的“查看轮次 / 指标 / 质量”。
- **危险操作**：列表/卡片内统一使用 `AppButton variant="danger-ghost"`：默认即有 danger 文字色，hover/focus 才出现 tint 背景；不再使用全局 `.row-action-danger` 工具类。
- **禁用态**：按钮使用统一的 neutral disabled surface；不要用整卡 `opacity` 表达禁用。

### 3.6 数据表格与状态

- **防裁切**：桌面 1440px 下核心表格必须完整展示所有列（含操作列）；通过 `width` / `minWidth` 压缩或合并冗余列。
- **加载与空状态互斥**：`DataTable` 在 `loading === true` 时不渲染空状态文案；桌面与手机卡片模式一致。
- **指标卡对齐**：同一 `MetricGrid` 内的 `MetricTile` 保持一致的 hint 槽位或等高对齐；`MetricTile` 本身不可点击，不加 hover 手势。

---

## 4. 维护约定

- 改 token 色值/圆角时，同时更新 `themeContrast.test.ts`、`brandAccent.test.ts`（如涉及品牌色）和本文档。
- 改导航密度时，优先使用 `--nav-item-height` 等 token；如果只是一次密度调整，更新本文档的“软规则”说明。
- 新增文案必须同时更新 `zh-CN.ts`；组件内不得出现新增硬编码中文。
- 新增可交互卡片才加 hover/focus；静态指标卡不加。
- 设计文档与实现冲突时，先判断属于硬规则还是软规则：硬规则改实现，软规则可以改文档，但不能两边都不动。
