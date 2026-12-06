# Logo 应用设计稿（简版）：Landing 页与产品页

日期：2026-12-06

## 意图
把已确认的 QueryJudge Logo 应用到 Landing 页和产品页的品牌触点，替换占位元素（Login 页的 "QJ" 文字方块、Landing 导航的装饰方块），统一品牌呈现。

## 背景约束
- 全站深色主题：`html.dark` + `.dark-surface`，`--surface: #111113`、`--text: #fafafa`、accent `#818cf8`
- 统一使用透明底 `packages/web/public/logo.svg`（深底已验证清晰；`logo-dark.svg` 仅用于外部场景）
- 引用方式：`<img src="/logo.svg">`（public 目录，与 favicon 同机制，dev/build 均可解析）
- 保留各页 HTML 文字 wordmark：与字号/字体/i18n 一致；`logo-lockup.svg` 不用于页内

## 触点与规格（我的取值，可改）
| 位置 | 文件 | 改动 |
| --- | --- | --- |
| Landing 导航 | `LandingPage.vue:104` | 移除 `.wordmark::before` 装饰方块，前置 20px 图标 |
| Landing 页脚 | `LandingPage.vue:285` | 前置 14px 图标 |
| Login 页 | `LoginPage.vue:84-85` | 删除 "QJ" `.brand-mark`，替换为 44px 图标（保留 wordmark+caption） |
| Setup 页 | `SetupPage.vue:80` | wordmark 前置 28px 图标 |
| 产品头部 | `AppLayout.vue:66` | `.app-brand` 前置 24px 图标，flex 对齐 |

## 非目标
- 不改主题配色体系
- 不做图标深色变体在页内的切换逻辑
- 不动 README（已另有 lockup 用途）

## 已选方案（用户批准）
图标 + HTML 文字 wordmark 的组合方式（备选：页内内联 logo-lockup.svg —— 会锁定字号/字体且无法 i18n，已排除；只放图标 —— 品牌识别弱，已排除）

## 测试
无现存测试断言这些 DOM 结构。按 TDD：为每个触点写结构性测试（图标 img 存在、src/alt 正确、占位元素已移除），先红后绿；全量 web 测试兜底。
