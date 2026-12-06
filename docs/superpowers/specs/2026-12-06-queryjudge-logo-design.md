# QueryJudge Logo 设计稿（简版）

日期：2026-12-06

## 意图
为 QueryJudge（搜索相关性测评平台）设计产品 Logo，用于 favicon、Web 应用头部与 README 品牌展示。

## 概念
「Q + 放大镜 + 判定符」：
- 字母 **Q** 的圆环同时构成一个**放大镜镜片**，Q 的尾巴以约 45° 向下延伸成为**镜柄**——一眼读出「查询（Query）+ 审视」；
- 镜片内部嵌入一个**对勾（判定符）**，呼应「判定（Judge）」与 0–3 打分、黄金题质控的产品内核；
- 整体为扁平几何矢量，圆角处理，现代开源工具气质（Linear/Vercel 方向），小尺寸（16px favicon）下仍清晰可辨。

## 视觉规格
- 主色：Indigo `#4F46E5`（与现有 Web UI 的 indigo 体系一致，深浅变体 `#6366F1` / `#3730A3`）
- 点缀色：Emerald `#4ADE80`（对勾/判定符，取自现有 UI 的成功色）
- 深色底版本：图标不变，置于 `#111113` 圆角方块上
- 图标画布：64×64 viewBox，8px 网格对齐

## 交付物（手写 SVG，进仓库）
1. `packages/web/public/logo.svg` — 图标主版本（透明底，favicon/通用）
2. `packages/web/public/logo-dark.svg` — 深色底变体
3. `packages/web/public/logo-lockup.svg` — 横向组合：图标 + 「QueryJudge」字标（README/页头用）
4. 在 `packages/web/index.html` 挂上 favicon 引用（如尚未存在）

## 非目标
- 不做品牌全套 VI（名片、信封等）
- 不改 Web UI 的配色体系，仅沿用
- 不使用 AI 位图生成，全部为手写矢量（可无损缩放、可 Git 审查）

## 已选方向（用户确认）
- 概念：Q + 放大镜/判定符（备选：法槌/天平 —— 法律感过重；评分图表 —— 品类联想弱；纯字母 —— 最中性但信息量低，已排除）
- 交付：直接产出 SVG 源文件进仓库
