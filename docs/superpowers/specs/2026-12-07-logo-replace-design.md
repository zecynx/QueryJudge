# QueryJudge 产品 Logo 替换设计（2026-12-07）

## 意图

用户提供了官方新版 Logo（AI 矢量导出、文字已转路径轮廓），替换上一版手工绘制的 Logo
（`ee26299`/`5d48a17` 引入的「Q 环 + 绿勾 + Inter 字标」）。新版设计：Q 为放大镜、
J 为对勾，"Query" / "Judge" 双色。

源文件（用户提供，位于 ~/Downloads）：

- `QueryJudge_logo-black-bg.svg` — 深色主题用：透明背景，`#FBFCFD`（Query）+ `#68A8FD`（Judge/装饰）
- `QueryJudge_logo.svg` — 白色主题用（未来浅色主题）：藏青 `#042262` + 蓝 `#0267FE`，
  **内置不透明白底矩形**（只能放在白/浅背景上）

## 目标 / 非目标

- 目标：产品内全部 Logo 触点换成新版深色版；favicon 换新；白色版入库备用
- 非目标：不改 App 主题色（`#4F46E5` 系保持不变）；不实现浅色主题切换
- 反目标：保留旧版靛蓝+绿 Logo 的任何可见痕迹

## 关键事实（已测量）

- 深色版 viewBox `0 0 1728 576`，实际图形 bbox `179,166 1396×219`，比例 6.374
- 白色版 viewBox `0 0 2172 724`，图形 bbox（排除白底矩形）`225,210 1754×278`，比例 6.309
- 现有 lockup 比例 6.34，现有 5 个触点显示尺寸（108×17 / 76×12 / 191×30 / 102×16）
  与新版比例兼容，**代码不用改尺寸**
- 深色版路径结构：path[0] = Q 字形（#FBFCFD，bbox 179,166 230×219），
  path[1] = Q 内蓝色弧线（#68A8FD），path[2..10] = 其余字母
- 新文件无内嵌字体（文字为纯路径），无需 OFL 声明

## 方案（已选定）

1. **`packages/web/public/logo-lockup.svg`**：用深色版内容替换，viewBox 裁剪为
   `179 166 1396 219`（去留白，使显示尺寸可预期）。5 个引用点
   （LandingPage nav/footer、LoginPage、SetupPage、AppLayout）路径与尺寸不变。
2. **`packages/web/public/logo-lockup-light.svg`**：白色版原样入库（含其自带白底），
   暂无任何引用，留待浅色主题开发。
3. **`packages/web/public/logo.svg`（favicon/独立图标）**：新建方形图标——
   512×512 圆角矩形底（`#111113`，rx≈112），中央放置深色版的 Q 字形
   （path[0]+path[1]，约 1.5× 缩放居中，图形约占 tile 64% 高度）。
   `index.html` favicon 引用路径不变。
4. **删除 `packages/web/public/logo-dark.svg`**（旧独立图标，代码中已无引用）。

## 考虑过的其他方案

- 保留原 viewBox 留白、在 CSS 里补偿：不可行，留白比例会让同一 height 下视觉尺寸忽大忽小
- favicon 保留旧图标：与新产品形象不一致，否决（用户已确认用新 Q 裁剪 + 深色圆角底）
- favicon 透明底（无圆角矩形）：用户明确要求保留深色圆角底

## 测试调整

- `packages/web/src/pages/brandLogo.test.ts` 重写：断言新 lockup 的 viewBox、
  色值 `#FBFCFD`/`#68A8FD`、无 `<text>`/无内嵌字体；断言 favicon 含 `#111113`
  圆角矩形底与 Q 图形（#FBFCFD + #68A8FD）；断言 5 个触点引用与 alt="QueryJudge" 不变
- `authSetup.test.ts` 如涉及旧断言同步更新

## 构建方式（我的决定）

- 直接在主仓 main 分支提交（小型资产替换），提交后推送 origin
- Q 图形路径数据从用户提供的深色版中原样提取，不做任何重绘/简化
