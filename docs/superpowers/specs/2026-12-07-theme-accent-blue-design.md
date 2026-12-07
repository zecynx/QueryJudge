# 主题色切换为 Logo 蓝 设计（2026-12-07）

## 意图

新官方 Logo 启用后，产品主题色从靛蓝（indigo）切换为 Logo 蓝，统一品牌视觉。
（取代 2026-12-07 logo-replace 设计中「不改主题色」的非目标——用户已明确要求改。）

## 目标 / 非目标

- 目标：深色界面 accent 家族全部换成深色版 Logo 蓝 `#68A8FD` 及其衍生阶；
  `:root` 浅色兜底换成白色版 Logo 蓝 `#0267FE` 家族（呼应未来浅色主题）
- 非目标：不动相关性 0-3 热度色阶（黄橙绿数据色）、success/warning/danger 状态色；
  不做浅色主题本身
- 反目标：仓库 token 文件中残留任何旧靛蓝色值

## 关键事实（已侦查）

- 全站 accent 均通过 `var(--accent)` 等 token 引用，无散落硬编码；
  改动收敛在 `packages/web/src/ui/tokens.css` 与 `packages/web/src/ui/theme.css`
- `--accent-strong` 仅经 `--el-color-primary-dark-2` 间接使用；`--focus` 用于聚焦描边
- 主按钮文字色为 `--bg`（深底反白），`#68A8FD` 为浅色，对比度依然成立
- 无测试锁定旧色值

## 方案（用户已确认深色用 #68A8FD；衍生色阶为执行者决定）

`tokens.css` 深色作用域（`html.dark, .dark-surface`）：

| token | 旧 | 新 |
|---|---|---|
| `--accent` | `#818cf8` | `#68A8FD` |
| `--accent-strong` | `#6366f1` | `#4593F2` |
| `--accent-soft` | `rgba(129,140,248,0.12)` | `rgba(104,168,253,0.12)` |
| `--focus` | `rgba(129,140,248,0.45)` | `rgba(104,168,253,0.45)` |

`tokens.css` `:root`（浅色兜底）：`--accent: #0267FE`，`--accent-strong: #0252CC`。

Element Plus 浅色阶（`theme.css` 4 处 + `tokens.css :root` 5 处），靛蓝阶 → Tailwind 蓝阶：
`light-3 #a5b4fc→#93c5fd`、`light-5 #c7d2fe→#bfdbfe`、`light-7 #e0e7ff→#dbeafe`、
`light-8 #eef2ff→#eff6ff`、`light-9 #f5f3ff→#f0f7ff`（仅 :root；深色作用域的
light-9 已是 `var(--accent-soft)`，自动跟随）。

## 考虑过的其他方案

- 深色用 `#0267FE`：深底上偏暗、链接/按钮可读性差——用户已确认排除
- 只改 `--accent` 一行：衍生阶（hover/soft/focus/浅色阶）会残留靛蓝色相，否决

## 测试

新增 `packages/web/src/ui/brandAccent.test.ts`：断言两个 token 文件含新色值、
不含任何旧靛蓝色值（`#818cf8`/`#6366f1`/`#a5b4fc`/`#c7d2fe`/`#e0e7ff`/`#eef2ff`/`#f5f3ff`/
`129, 140, 248`/`129,140,248`）。

## 构建方式（我的决定）

- 直接 main 分支提交并推送（同上一任务的既定工作流）
- 改完起 vite 预览交给用户目检后再收尾
