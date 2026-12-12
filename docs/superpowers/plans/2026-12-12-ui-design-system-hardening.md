# UI Design System Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native execution in this session). Steps use checkbox syntax.

**Goal:** Keep the new slate/blue visual direction, make the new blue the official brand blue, and close all review findings with green tests.

**Architecture:** Token-first changes. Tests read tokens/components as the project already does for theme contracts. Behavior changes get component tests in the existing Vitest/happy-dom suite.

**Tech Stack:** Vue 3, Element Plus, Vitest, happy-dom, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-12-ui-design-system-hardening-design.md`

## Global Constraints

- Normal text contrast >= 4.5:1; focus/UI boundary >= 3:1.
- No new hardcoded user-facing copy in `.vue`; use `packages/web/src/locales/zh-CN.ts`.
- Colors/radii/motion use tokens.
- Touch targets >= 36px.
- Run tests before commits; do not weaken contrast thresholds.
- Worktree: `/Users/blacexo/.local/share/opencode/worktree/e0a278/silent-planet`, branch `fix/ui-design-system`.

---

### Task 1: Brand palette and assets

**Files:**
- Modify: `packages/web/src/ui/tokens.css`
- Modify: `packages/web/public/logo.svg`
- Modify: `packages/web/public/logo-lockup.svg`
- Modify: `packages/web/public/logo-lockup-light.svg`
- Modify: `packages/web/src/pages/LandingPage.vue`
- Test: `packages/web/src/ui/brandAccent.test.ts`
- Test: `packages/web/src/components/landing/landingTokens.test.ts`

- [ ] Write failing brand tests: assert new token values and assert logo SVGs contain `#2563EB` / `#60A5FA`.
- [ ] Run brand tests; verify they fail on logo assets (tokens already new).
- [ ] Update logo SVGs.
- [ ] Update landing dark overrides/remove obsolete overrides; update landing token tests to new values and `#12151B`.
- [ ] Run brand + landing tests; verify pass.

### Task 2: Contrast hardening

**Files:**
- Modify: `packages/web/src/ui/tokens.css`
- Modify: `packages/web/src/ui/patterns/GradeBadge.vue`
- Modify: text color usages of `var(--warning)` in pages/components
- Modify: `packages/web/src/ui/themeContrast.test.ts`

- [ ] Write failing contrast tests: dark primary hover 4.5, warning text 4.5, GradeBadge composite on surface/surface-raised, dark grade-0 selected 4.5.
- [ ] Run contrast tests; verify expected failures.
- [ ] Set dark `--accent-fill-hover` to `#1D4ED8`; lift dark `--grade-0` to `#94A3B8`.
- [ ] Change warning text usages to `--warning-on-tint`.
- [ ] GradeBadge: neutral text + per-grade tint/border variables.
- [ ] Run contrast tests; verify pass.

### Task 3: GradeScale selected/hover and locale

**Files:**
- Modify: `packages/web/src/ui/patterns/GradeScale.vue`
- Modify: `packages/web/src/locales/zh-CN.ts`
- Modify: `packages/web/src/pages/DashboardPage.vue`
- Test: new `packages/web/src/ui/patterns/gradeScaleContract.test.ts`

- [ ] Write failing tests: hover selectors exclude `.is-selected`; GradeScale uses locale keys; dashboard token-savings hint comes from locale and is conditional/generic.
- [ ] Run tests; verify fail.
- [ ] Implement `:not(.is-selected)` hover selectors, i18n labels/aria/fallback, locale keys, dashboard hint.
- [ ] Run tests; verify pass.

### Task 4: DataTable loading/empty contract

**Files:**
- Modify: `packages/web/src/ui/patterns/DataTable.vue`
- Test: `packages/web/src/ui/patterns/taskPatterns.test.ts`
- Test: `packages/web/src/ui/patterns/dataTableResponsive.test.ts`

- [ ] Write failing tests: desktop loading hides empty copy; phone loading hides `.data-table__empty`.
- [ ] Run tests; verify fail.
- [ ] Render card empty state only when `!loading`; blank desktop empty text while loading; round empty state with `--radius-md`.
- [ ] Run tests; verify pass.

### Task 5: Shell/nav/header and scroll reset

**Files:**
- Modify: `packages/web/src/components/AppLayout.vue`
- Modify: `packages/web/src/ui/tokens.css` (if needed)
- Test: `packages/web/src/components/AppLayout.responsive.test.ts`

- [ ] Write failing source/behavior tests: uses `--nav-item-height` 36; no `!important`; active inset 2px indicator; header token button border/radius; route change resets `.app-main` scrollTop.
- [ ] Run tests; verify fail.
- [ ] Implement token height, remove `!important`, add active indicator, header token border/radius, main ref + route watcher reset.
- [ ] Run tests; verify pass.

### Task 6: Danger-ghost row actions

**Files:**
- Modify: `packages/web/src/ui/primitives/AppButton.vue`
- Modify: `packages/web/src/ui/theme.css`
- Modify: `packages/web/src/pages/ApiTokensPage.vue`
- Modify: `packages/web/src/pages/QuerySetsPage.vue`
- Modify: `packages/web/src/pages/SearchSourcesPage.vue`
- Modify: `packages/web/src/pages/LlmConfigsPage.vue`
- Modify: `packages/web/src/pages/ProjectManagementPage.vue`
- Test: `packages/web/src/ui/primitives/primitives.test.ts`
- Test: `packages/web/src/pages/queryMigration.test.ts`

- [ ] Write failing AppButton test for `danger-ghost`; update queryMigration selector to the semantic variant.
- [ ] Run tests; verify fail.
- [ ] Add variant + styles; replace page usages; remove `.row-action-danger`; remove local roster delete style.
- [ ] Run tests; verify pass.

### Task 7: Visual cleanup and docs

**Files:**
- Modify: `packages/web/src/pages/LlmConfigsPage.vue`
- Modify: `packages/web/src/ui/patterns/MetricTile.vue`
- Modify: `packages/web/src/ui/primitives/AppProgress.vue`
- Modify: `packages/web/src/pages/ArbitrationPage.vue`
- Modify: `packages/web/src/components/RoundCreateWizard.vue`
- Modify: `packages/web/src/pages/DashboardPage.vue`
- Modify: `packages/web/src/components/AppLayout.responsive.test.ts` (stale comment)
- Modify: `docs/ui-design-system.md`

- [ ] Replace whole-card opacity with border/background; remove non-interactive hover on MetricTile; round progress/arbitration/raw radii.
- [ ] Update stale test comment.
- [ ] Rewrite design doc to match final palette/nav/header/button hierarchy and document soft-rule decisions.
- [ ] Run affected tests; verify pass.

### Task 8: Full verification

- [ ] `pnpm --filter web test`
- [ ] `pnpm --filter web build`
- [ ] `pnpm --filter web check:ui-imports`
- [ ] Commit in logical commits; report branch and evidence.
