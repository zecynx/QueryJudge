# QueryJudge Logo 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 产出 QueryJudge 产品 Logo 的手写 SVG（图标主版、深色底变体、横向字标），并接入 Web 应用 favicon。

**Architecture:** 无代码逻辑，全部为静态矢量资产。图标概念：字母 Q 的圆环 = 放大镜镜片，Q 尾 45° 延伸为镜柄，镜片内嵌绿色对勾。64×64 viewBox、8px 网格对齐，小尺寸可辨。

**Tech Stack:** 手写 SVG（无依赖）；验证方式为浏览器渲染预览 + 小尺寸检查，无单元测试（纯视觉资产，TDD 不适用，以视觉验证步骤替代）。

**Spec:** docs/superpowers/specs/2026-12-06-queryjudge-logo-design.md

## Global Constraints

- 主色 Indigo `#4F46E5`，深浅变体 `#6366F1` / `#3730A3`；对勾 Emerald `#4ADE80`；深底 `#111113`
- 图标画布 viewBox `0 0 64 64`，所有关键点对齐 8px 网格，描边圆角（stroke-linecap: round）
- SVG 必须手写、可读、带注释分节，不含 AI 位图或外链资源
- 仅改 `packages/web/`，不触碰其他包

## Review Focus

1. 16px favicon 尺寸下图标糊成一团 → 每个图标任务含"16×16 渲染检查"步骤
2. 深色底变体在浅底下不可见或反之为纯白图 → dark 变体在两种背景下各渲染一次
3. 对勾在镜片中比例失衡（喧宾夺主或看不见）→ 预览时以缩略图尺寸确认主次层级
4. lockup 字标与图标基线不齐 → lockup 任务含字标/图标垂直对齐检查
5. `index.html` favicon 路径在 Vite dev 与 build 后都可解析 → 用 `pnpm build` 后 dist 检查

---

### Task 1: 图标主版 `logo.svg`

**Files:**
- Create: `packages/web/public/logo.svg`

**Interfaces:**
- Produces: 64×64 图标 SVG，后续 Task 2/3 复用同一组几何参数（圆环圆心、半径、柄角度、对勾路径）

- [ ] **Step 1: 写图标 SVG**

结构：圆环（stroke 绘制的 Q 圆环，indigo `#4F46E5`）+ 45° 镜柄（同色圆头粗描边）+ 镜片内对勾（`#4ADE80`，圆头描边）。透明底。关键几何：圆环圆心约 (26, 26)、半径约 18、描边宽约 8；镜柄从圆环右下边缘延伸至约 (52, 52)；对勾位于圆环内。

- [ ] **Step 2: 浏览器渲染验证**

用 browser.preview 打开该文件；确认：圆环正圆、柄角度约 45°、对勾居中且层级次于圆环。

- [ ] **Step 3: 小尺寸检查**

浏览器中缩至 16×16（或截图缩略）确认：整体仍可辨认为"Q/放大镜"，对勾允许在 16px 下弱化为色块但不能糊出圆环外。

- [ ] **Step 4: Commit**

```bash
git add packages/web/public/logo.svg docs/superpowers/plans docs/superpowers/specs
git commit -m "feat(web): add QueryJudge logo icon (Q + magnifier + check)"
```

### Task 2: 深色底变体 `logo-dark.svg`

**Files:**
- Create: `packages/web/public/logo-dark.svg`

**Interfaces:**
- Consumes: Task 1 的几何参数与对勾路径（直接复用，仅加底板）
- Produces: 深色底图标，README 深色场景/社交媒体卡片可用

- [ ] **Step 1: 写深色变体 SVG**

复用 Task 1 图标几何，外加 `#111113` 圆角矩形底板（圆角约 12），图标主体保持 indigo + emerald；若对比度不足，圆环提亮为 `#6366F1`。

- [ ] **Step 2: 双背景渲染验证**

在浏览器分别置于白底与黑底下查看：白底下底板边缘清晰；黑底下图标本体不发灰、对勾可读。

- [ ] **Step 3: Commit**

```bash
git add packages/web/public/logo-dark.svg
git commit -m "feat(web): add dark-background logo variant"
```

### Task 3: 横向字标 `logo-lockup.svg`

**Files:**
- Create: `packages/web/public/logo-lockup.svg`

**Interfaces:**
- Consumes: Task 1 的图标几何（缩小置于左侧）
- Produces: 横向组合（图标 + "QueryJudge" 文字），README/页头使用

- [ ] **Step 1: 写字标 SVG**

viewBox 高约 64、宽约 260；左侧为 Task 1 图标，右侧为 SVG `<text>` 或手工路径文字 "QueryJudge"，indigo `#3730A3`（或深灰 `#111113`）字色，字标基线与图标视觉中心对齐。

- [ ] **Step 2: 渲染与对齐检查**

浏览器打开确认：图标与文字垂直居中对齐、间距约 12px、整组在 24px 高缩放下文字仍可读。

- [ ] **Step 3: Commit**

```bash
git add packages/web/public/logo-lockup.svg
git commit -m "feat(web): add horizontal logo lockup"
```

### Task 4: favicon 接入

**Files:**
- Modify: `packages/web/index.html:10`（`<title>` 前插入 link）

- [ ] **Step 1: 插入 favicon 引用**

在 `<head>` 内、`<title>` 之前加入：`<link rel="icon" type="image/svg+xml" href="/logo.svg" />`

- [ ] **Step 2: build 验证**

Run: `pnpm --filter web build`（或仓库既有构建命令）
Expected: 构建成功，且 `packages/web/dist/logo.svg` 存在（public 目录被拷贝）

- [ ] **Step 3: Commit**

```bash
git add packages/web/index.html
git commit -m "feat(web): wire favicon to logo.svg"
```
