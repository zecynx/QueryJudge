# QueryJudge UI 设计规范（Product-Grade Design System）

> 本文档从专业产品 UI 设计师视角，结合对 QueryJudge 当前界面（Light / Dark、Desktop 1440×900 / Mobile 390×844）的实机走查与源码审计，制定一套可落地的产品级 UI 规范。

---

## 1. 产品定位与标杆参照（Product Benchmarks）

QueryJudge 是**搜索相关性评测与 AI 评分校准工作台**，核心用户高频穿梭于「运行台监控」「轮次与报告分析」「AI 评分员校准」「人工标注与盲仲裁」四个场景。

| 参照产品 | 借鉴维度 | 在 QueryJudge 中的落地 |
| :--- | :--- | :--- |
| **Linear** | 极简克制的单强调色、高密度紧凑侧边栏、发丝线边框（Hairline Borders）、等宽数字对齐 | 侧边栏 `36px` 紧凑行高、卡片 `1px solid var(--line)`、KPI 统一 `tabular-nums`、严格控制实心主按钮数量 |
| **Vercel** | 精准的明暗双主题层级（Warm/Neutral Light vs Deep Zinc Dark）、清晰的排版对比 | 保留已通过 WCAG AA 校验的 `#FAFAF7/#FFFFFF` 浅色与 `#09090B/#111113/#18181B` 深色表面层级 |
| **Scale AI / Label Studio** | 人工标注与仲裁台的高效人机工程学、键盘快捷键视觉暗示、信息零冗余 | 仲裁评分卡片去除重复数字前缀、优化属性列表层级、强化快捷键与选中态反馈 |

---

## 2. 现状诊断（UI Audit Findings）

通过实机浏览与代码审计，当前版本存在以下 6 类影响产品一致性的问题：

1. **圆角体系分裂（Shape Lock Violation）**：Element Plus 控件使用 `6px` 圆角，但 `MetricTile`、`GradeBadge`、`StatusBadge`、顶部 `.user-menu`、`.nav-toggle`、`ThemeToggle` 以及 `LlmConfigsPage` 卡片混用 `border-radius: 0`（直角），导致界面像“多套组件拼装”。
2. **暗色模式侧边栏激活态缺失**：在 Dark 模式下，侧边栏当前激活菜单项（如 `运行台`）仅靠文字变蓝区分，缺少浅色模式下清晰可见的 `--accent-soft` 背景填充与左侧指示条。
3. **侧边栏垂直密度过高**：12 个导航项在 4 个分组下几乎占满 `900px` 高度，底部缺乏呼吸感。
4. **主按钮层级泛滥（Competing Primary CTAs）**：顶部栏已有全局主按钮 `新建评测`，而 `AI 评分员` 页面同时存在 `新建评分员` + 每张卡片的 `校准` 实心蓝按钮（同屏出现 4 个主按钮），削弱视觉焦点。
5. **表格列溢出与加载态重叠**：`AI 评分员 -> 校准记录` 表格在 `1440×900` 桌面端共有 9 列，最右侧 `操作/明细` 列被裁切；异步加载时 `加载中…` 遮罩下方同时透出 `暂无校准记录` 空状态文案。
6. **工作台与详情页微交互瑕疵**：
   - `Arbitration` 仲裁台：评分卡显示大号 `0` 下方又写 `0 不相关`（前缀重复）；商品属性上方存在空的 `属性` 表头行；禁用态 `提交裁决` 按钮对比度偏低。
   - `Dashboard` 焦点轮次卡片：`查看轮次` 带边框而相邻 `指标`、`质量` 为无边框文字链；`质量健康度` 前 3 张指标卡有副标题而第 4 张（`Token 节省`）留空，造成卡片底部不齐。
   - `RoundDetail` 轮次详情：页面 H1 泛称为 `轮次详情` 而非具体轮次名，副标题包含工程内部口径描述。

---

## 3. 核心设计规范（Design System Specification）

### 3.1 色彩与对比度（Color & Contrast — 保持 WCAG AA）

沿用已通过 `themeContrast.test.ts` 验证的色彩体系，严禁在页面组件内硬编码十六进制色值：

- **Surface 层级**：
  - Light：`--bg: #FAFAF7`（画布） → `--surface: #FFFFFF`（卡片/顶栏/侧栏） → `--surface-raised: #F4F4EF`（表头/次级容器） → `--surface-hover: #EDEDE7`
  - Dark：`--bg: #09090B` → `--surface: #111113` → `--surface-raised: #18181B` → `--surface-hover: #1F1F23`
- **单一强调色（Single Accent Locked）**：Light `--accent: #0267FE`，Dark `--accent: #68A8FD` / `--accent-fill: #2E6BE0`。全站仅此一个主色相，仅用于主操作、激活态、进度条与焦点环。
- **语义色**：Success / Warning / Danger / Info 与 Grade 0–3 仅用于状态与相关性等级表达。

### 3.2 形状锁定（Shape Lock — 唯一圆角标尺）

全站彻底消除非预期的 `border-radius: 0`，严格执行 4 档圆角标尺：

| Token | 值 | 适用元素 |
| :--- | :--- | :--- |
| `--radius-xs` | `4px` | `GradeBadge`、`StatusBadge`、`el-tag`、快捷键角标、紧凑型内联标签 |
| `--radius-sm` / `--radius` | `6px` | 按钮（`el-button`）、输入框、下拉框、侧边栏菜单项、顶栏图标按钮（`ThemeToggle` / `.user-menu` / `.nav-toggle`）、评分卡 |
| `--radius-md` | `8px` | 内容卡片（`MetricTile`、焦点轮次卡、AI 评分员卡、仲裁面板）、数据表格容器、弹窗（`el-dialog`）、提示条 |
| `--radius-full` | `9999px` | 状态指示圆点（`StatusBadge__dot`）、圆形徽章 |

### 3.3 排版与等宽数字（Typography & Tabular Numerals）

- **字体族**：无衬线 `--font-sans`（`Inter`, `PingFang SC`）；等宽 `--font-mono`（`IBM Plex Mono`）。
- **数字对齐**：所有 KPI 数值、准确率、Kappa、ECE、进度计数、时间戳必须启用 `font-variant-numeric: tabular-nums`。
- **字号层级**：
  - 页面主标题（Page H1）：`20px` / `600` / `letter-spacing: -0.01em`
  - 区块标题（Section H2）：`15px` / `600`
  - 正文与表单标签：`13px–14px` / `400–500`
  - 辅助说明 / 表头：`12px` / `500`
  - 微型徽章 / 分组标题：`11px` / `600`

### 3.4 导航与壳层规范（App Shell & Navigation）

- **侧边栏紧凑化**：
  - 导航项高度 `--nav-item-height: 36px`，左右内边距 `12px`，外侧横向留白 `8px`，圆角 `--radius-sm (6px)`。
  - 分组标题紧凑化（`font-size: 11px`，`padding: 12px 12px 4px`），确保 12 个导航项在 `900px` 高度下仍有充足底部留白。
  - **激活态明暗统一**：Light 与 Dark 模式下激活项均拥有 `background: var(--accent-soft)`、`color: var(--accent-on-tint)`、`font-weight: 500` 以及左侧 `2px` 强调色指示线。
- **顶栏控件统一**：`ThemeToggle`、`header-token-button`、`.user-menu`、`.nav-toggle` 统一采用 `--radius-sm (6px)` 圆角与 `1px solid var(--line)` 边框。

### 3.5 按钮层级规范（Button Hierarchy）

- **同屏主按钮唯一性**：实心主按钮（`type="primary"`）仅保留给当前上下文最核心的单一创建/提交动作。
- **卡片与列表内操作**：卡片内的高频操作（如 `校准`、`查看轮次`、`试标`）使用次级描边按钮（默认 `AppButton`）或统一风格的轻量按钮；避免同一操作栏内混用「有边框按钮 + 无边框文字链」。

### 3.6 数据表格与状态完整性（Tables & States）

- **防裁切原则**：桌面端 `1440px` 视口下，核心表格（如 `校准记录`）必须完整展示所有列（含操作列），通过精简列宽或合并冗余列消除右侧裁切。
- **加载与空状态互斥**：`DataTable` 在 `loading === true` 时不渲染 `EmptyState`，避免遮罩下出现空状态文字重叠。
- **指标卡基线对齐**：同一 `MetricGrid` 内的 `MetricTile` 保持一致的底部辅助信息槽位或等高对齐。
