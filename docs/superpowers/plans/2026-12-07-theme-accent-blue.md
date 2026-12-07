# 主题色切换为 Logo 蓝 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native, 用户已指示直接执行) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将深色界面 accent 家族从靛蓝切换为 Logo 蓝 `#68A8FD` 家族，`:root` 浅色兜底切换为 `#0267FE` 家族。

**Architecture:** 纯 token 值替换，只改 `packages/web/src/ui/tokens.css` 与 `packages/web/src/ui/theme.css` 两个文件；全站经 `var(--accent)` 自动跟随。

**Tech Stack:** CSS custom properties、Vitest（读文件断言）。

**Spec:** `docs/superpowers/specs/2026-12-07-theme-accent-blue-design.md`

## Global Constraints

- 逐字使用设计文档中的色值对照表，不自行微调
- 不动 `--grade-*` 热度色阶与 `--success/--warning/--danger/--info`
- 不动任何 `.vue` 组件（token 层改动即可全站生效）

## Review Focus

- `:root` 的 `--el-color-primary-light-9` 是 `#f5f3ff`（紫调）而 theme.css 深色作用域是 `var(--accent-soft)`：两处语义不同，替换时不得混用 → Task 1 断言各自的值
- `rgba(129, 140, 248, …)` 含空格变体：替换与断言都要覆盖两种写法 → Task 1 测试断言两种写法均不存在
- Element Plus `dark-2`/`light-9`（深色）引用的是 var()，自动跟随，不需要也不允许写死新蓝色 → Task 1 断言这两个引用保持 `var()` 形式

---

### Task 1: token 换色 + 回归 + 预览交付

**Files:**
- Modify: `packages/web/src/ui/tokens.css`
- Modify: `packages/web/src/ui/theme.css`
- Test: `packages/web/src/ui/brandAccent.test.ts`（新建）

**Interfaces:**
- Consumes: 无
- Produces: 无（纯样式值变更，无新接口）

- [ ] **Step 1: 写失败测试**

新建 `packages/web/src/ui/brandAccent.test.ts`：

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const tokens = readFileSync(resolve(process.cwd(), "src/ui/tokens.css"), "utf8");
const theme = readFileSync(resolve(process.cwd(), "src/ui/theme.css"), "utf8");
const all = tokens + theme;

describe("brand accent is the logo blue", () => {
  it("dark scope uses the logo blue family", () => {
    expect(tokens).toContain("--accent: #68A8FD");
    expect(tokens).toContain("--accent-strong: #4593F2");
    expect(tokens).toContain("--accent-soft: rgba(104, 168, 253, 0.12)");
    expect(tokens).toContain("--focus: rgba(104, 168, 253, 0.45)");
  });

  it("light fallback uses the light-logo blue", () => {
    expect(tokens).toContain("--accent: #0267FE");
    expect(tokens).toContain("--accent-strong: #0252CC");
  });

  it("element-plus light tints moved to the blue scale", () => {
    for (const v of ["#93c5fd", "#bfdbfe", "#dbeafe", "#eff6ff"]) {
      expect(all).toContain(v);
    }
  });

  it("leaves no indigo values behind", () => {
    for (const old of ["#818cf8", "#6366f1", "#a5b4fc", "#c7d2fe", "#e0e7ff", "#eef2ff", "#f5f3ff", "129, 140, 248", "129,140,248"]) {
      expect(all).not.toContain(old);
    }
  });

  it("keeps dark-scope el derived colors as var() references", () => {
    expect(theme).toContain("--el-color-primary-dark-2: var(--accent-strong)");
    expect(theme).toContain("--el-color-primary-light-9: var(--accent-soft)");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/web && pnpm vitest run src/ui/brandAccent.test.ts`
Expected: FAIL（accent 仍是 `#818cf8` 等）

- [ ] **Step 3: 替换 token 值**

`tokens.css`：
- `:root`：`--accent: #818cf8` → `#0267FE`；`--accent-strong: #6366f1` → `#0252CC`；
  `light-3 #a5b4fc`→`#93c5fd`、`light-5 #c7d2fe`→`#bfdbfe`、`light-7 #e0e7ff`→`#dbeafe`、
  `light-8 #eef2ff`→`#eff6ff`、`light-9 #f5f3ff`→`#f0f7ff`
- 深色作用域：`--accent: #818cf8` → `#68A8FD`；`--accent-strong: #6366f1` → `#4593F2`；
  `--accent-soft`/`--focus` 的 `129, 140, 248` → `104, 168, 253`

`theme.css`：4 个浅色阶同表替换（无 light-9/#f5f3ff）。

注意 `:root` 与深色作用域各有 `--accent`/`--accent-strong`，值不同，逐处编辑不用全局替换。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd packages/web && pnpm vitest run src/ui/brandAccent.test.ts`
Expected: PASS 5/5

- [ ] **Step 5: 全量回归**

Run: `cd packages/web && pnpm test`
Expected: 全部通过（基线 412 + 新增 5）

- [ ] **Step 6: Commit**

```bash
git add packages/web/src/ui/tokens.css packages/web/src/ui/theme.css packages/web/src/ui/brandAccent.test.ts docs/superpowers/specs/2026-12-07-theme-accent-blue-design.md
git commit -m "feat: switch brand accent to the logo blue"
```

- [ ] **Step 7: 预览交付（不推送）**

起 vite dev server，把 Landing / Login URL 交给用户目检。**用户确认后再推送。**
