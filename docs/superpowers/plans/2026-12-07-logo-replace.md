# Logo 替换（用户官方新版）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将产品全部 Logo 触点切换为用户提供的新版 Logo（深色版上线、白色版入库备用、favicon 换为新 Q + 深色圆角底）。

**Architecture:** 纯静态资产替换。`packages/web/public/` 下：新 lockup 覆盖旧文件（5 个引用点零代码改动）、新 favicon 覆盖 `logo.svg`、白色版新增为 `logo-lockup-light.svg`（无引用）、删除旧 `logo-dark.svg`。

**Tech Stack:** SVG 静态资产、Vitest（读取文件内容做断言）。

**Spec:** `docs/superpowers/specs/2026-12-07-logo-replace-design.md`

## Global Constraints

- 新 lockup viewBox 必须为 `179 166 1396 219`（裁掉源文件留白，源 viewBox `0 0 1728 576`）
- 色值逐字保留源文件：深色版 `#FBFCFD` / `#68A8FD`；白色版 `#042262` / `#0267FE` / `#76A7FD`
- favicon：viewBox `0 0 512 512`，圆角矩形底 `fill="#111113"` `rx="112"`，Q 图形 = 深色版源文件 path[0]（#FBFCFD）+ path[1]（#68A8FD）原样提取，外层 `transform="translate(-184.3 -156.6) scale(1.4977)"` 居中（图形高约 328/512 ≈ 64%）
- 不修改 LandingPage / LoginPage / SetupPage / AppLayout / index.html 中的任何引用（路径与尺寸保持不变）
- 路径数据从源文件原样拷贝，不做简化/重绘

## Review Focus

- 白色版内置不透明白底：任何深色界面误引用它会带一块白块 → Task 2 断言仓库代码中无 `logo-lockup-light` 引用
- 删除 `logo-dark.svg` 后残留引用会 404 → Task 2 断言全仓库无 `logo-dark` 引用
- favicon 16px 下的可读性（粗圆 Q + 深底）→ Task 2 视觉验证步骤
- lockup 比例 6.374 vs 旧 6.34，高度属性 12–30px 处宽度最大漂移 <1px，无需调整 → Task 1 视觉验证步骤确认
- 源文件含 `xmlns:xlink` 等冗余声明：保留无害，不要求清理

---

### Task 1: 替换 lockup 为新版深色版

**Files:**
- Modify: `packages/web/public/logo-lockup.svg`（整体覆盖）
- Test: `packages/web/src/pages/brandLogo.test.ts`

**Interfaces:**
- Consumes: 源文件 `~/Downloads/QueryJudge_logo-black-bg.svg`
- Produces: `/logo-lockup.svg`（公开 URL 不变，供既有 5 个 `<img>` 引用）

- [ ] **Step 1: 写失败测试**

在 `brandLogo.test.ts` 末尾新增 describe：

```ts
describe("logo assets (2026-12 official version)", () => {
  const lockup = readFileSync(resolve(process.cwd(), "public/logo-lockup.svg"), "utf8");

  it("lockup is the official dark version trimmed to its artwork", () => {
    expect(lockup).toContain('viewBox="179 166 1396 219"');
    expect(lockup).toContain("#FBFCFD");
    expect(lockup).toContain("#68A8FD");
    expect(lockup).not.toContain("<text");
    expect(lockup).not.toContain("@font-face");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/brandLogo.test.ts`
Expected: FAIL（新 describe 的断言失败：旧文件 viewBox 是 `0 0 168 26.5` 且含 `@font-face`）

- [ ] **Step 3: 生成新 lockup**

用脚本完成（保证路径数据逐字节不变）：读 `~/Downloads/QueryJudge_logo-black-bg.svg`，
将 `<svg` 标签中的 `width="1728" height="576" viewBox="0 0 1728 576"` 替换为
`width="1396" height="219" viewBox="179 166 1396 219"`，写入 `packages/web/public/logo-lockup.svg`。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/brandLogo.test.ts`
Expected: PASS（含原有 6 个触点断言——路径/尺寸/alt 均未变）

- [ ] **Step 5: 视觉验证**

起 vite dev，浏览器打开 Landing 页截图确认 nav 处新字标渲染正常、无拉伸留白。
（宽高比 6.374，108×17 下自然宽度 108.4，无变形。）

- [ ] **Step 6: Commit**

```bash
git add packages/web/public/logo-lockup.svg packages/web/src/pages/brandLogo.test.ts
git commit -m "feat: replace brand lockup with the official dark version"
```

### Task 2: favicon 换新 Q 圆角图标 + 白色版入库 + 清理旧图标

**Files:**
- Modify: `packages/web/public/logo.svg`（整体覆盖为方形图标）
- Create: `packages/web/public/logo-lockup-light.svg`
- Delete: `packages/web/public/logo-dark.svg`
- Test: `packages/web/src/pages/brandLogo.test.ts`

**Interfaces:**
- Consumes: 源文件 `~/Downloads/QueryJudge_logo-black-bg.svg`（path[0]、path[1] 的 d 属性）、`~/Downloads/QueryJudge_logo.svg`（原样拷贝）
- Produces: `/logo.svg`（favicon，index.html 既有引用）、`/logo-lockup-light.svg`（备用品，禁止引用）

- [ ] **Step 1: 写失败测试**

在 Task 1 新增的 describe 内追加：

```ts
const icon = readFileSync(resolve(process.cwd(), "public/logo.svg"), "utf8");

it("favicon is the new Q on a dark rounded tile", () => {
  expect(icon).toContain('viewBox="0 0 512 512"');
  expect(icon).toContain('fill="#111113"');
  expect(icon).toContain('rx="112"');
  expect(icon).toContain("#FBFCFD");
  expect(icon).toContain("#68A8FD");
});

it("keeps the light-theme lockup unreferenced until the light theme ships", () => {
  const light = readFileSync(resolve(process.cwd(), "public/logo-lockup-light.svg"), "utf8");
  expect(light).toContain("#042262");
  for (const source of [landing, login, setup, layout]) {
    expect(source).not.toContain("logo-lockup-light");
  }
});

it("leaves no references to the retired dark-tile icon", () => {
  for (const source of [landing, login, setup, layout]) {
    expect(source).not.toContain("logo-dark");
  }
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/pages/brandLogo.test.ts`
Expected: FAIL（`logo.svg` 仍是旧设计、`logo-lockup-light.svg` 不存在 → readFileSync 抛错）

- [ ] **Step 3: 生成三个资产**

1. `public/logo.svg`：新建文件——`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">`，
   内含 `<rect width="512" height="512" rx="112" fill="#111113"/>` 和
   `<g transform="translate(-184.3 -156.6) scale(1.4977)">` 包裹的两条 `<path>`
   （d 属性从深色版源文件的 path[0]、path[1] 逐字节拷贝，fill 保留 `#FBFCFD`/`#68A8FD`）。
2. `public/logo-lockup-light.svg`：`~/Downloads/QueryJudge_logo.svg` 原样拷贝。
3. 删除 `public/logo-dark.svg`（`git rm`）。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/pages/brandLogo.test.ts`
Expected: PASS

- [ ] **Step 5: 视觉验证 favicon**

浏览器直接打开 `/logo.svg` 并截图（深色页底），确认：圆角深底、Q 居中、
Q 内蓝色弧线可见。再渲染一个 16px 尺寸的 `<img>` 检查小尺寸可辨。

- [ ] **Step 6: Commit**

```bash
git add packages/web/public/logo.svg packages/web/public/logo-lockup-light.svg packages/web/src/pages/brandLogo.test.ts
git rm packages/web/public/logo-dark.svg   # 若 Step 3 未用 git rm
git commit -m "feat: new Q favicon on dark tile; archive light-theme lockup"
```

### Task 3: 全量回归 + 推送

**Files:**
- 无新增改动

- [ ] **Step 1: 全量测试**

Run: `cd packages/web && pnpm test`（含 brandLogo、authSetup 等全部套件）
Expected: 全部通过（基线 408 + 新增断言）

- [ ] **Step 2: 全局确认无残留引用**

Run: `grep -rn "logo-dark" packages/web/src packages/web/index.html`
Expected: 无输出

- [ ] **Step 3: 推送**

```bash
git push origin main
```
