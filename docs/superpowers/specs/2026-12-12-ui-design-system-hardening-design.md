# UI Design System Hardening — Design

## Intent

Keep the new slate + blue look (the product owner finds it more comfortable than the previous warm palette), make the new blue the official brand blue, and close the gaps found in review: failing tests, brand/doc drift, contrast regressions, the GradeScale selected-state bug, incomplete table state handling, locale violations, and inconsistent destructive action styling.

## Goals

- Adopt `#2563EB` (light) / `#60A5FA` (dark) as the brand blue, update logo assets, docs, and tests together.
- Keep the current shell/nav density as the intended design, but make touch targets comply with the 36px minimum.
- Ensure normal-size text meets WCAG AA 4.5:1 in both themes, especially dark primary hover, warning text, and tinted grade badges.
- Make loading and empty states mutually exclusive on desktop and phone.
- Preserve the selected grade state while hovering.
- Route all changed user-facing copy through `zh-CN.ts`.
- Unify destructive row actions behind a real `AppButton` variant.
- Leave the web test suite, build, and UI-import guard green.

## Non-goals

- Redesigning the whole shell or re-litigating the visual direction.
- Removing pre-existing debt unrelated to this review (e.g. every hardcoded DataTable label).
- Changing backend/domain behavior.

## Hard rules vs. soft rules

Hard rules stay:

- Tests must be green before commit.
- WCAG AA 4.5:1 for normal text, 3:1 for focus/UI boundaries.
- Frontend copy goes through the locale pack.
- Colors, radii, spacing, and motion use tokens.
- TDD for behavior changes.
- Touch targets at least `--tap-min` (36px).

Soft rules become design decisions documented in `docs/ui-design-system.md`:

- Exact old palette hex values are replaced by the new blue family.
- Nav density: 36px height is kept for touch; 10px horizontal padding / 10px margin is intentional.
- Active nav weight 600 and the 2px inset indicator are the intended treatment.
- The token icon button gets the same border/radius treatment as the other header controls.
- One bordered secondary action plus ghost links in the same action bar is allowed when the hierarchy is clear.
- Progress bars may use full rounding; tiny inline badges may use `--radius-xs`.

## Approaches considered

1. **Strict old spec** — revert palette and nav to the old document. Rejected: the product owner prefers the new palette.
2. **Doc follows design (chosen)** — keep the new look, update brand assets/docs/tests, fix only hard accessibility and state-contract problems.
3. **Hybrid** — keep new blue but restore every old pixel value. Rejected: it would trade a better-looking, intentional density for document literalism.

## Decisions

- Brand tokens: light `--accent: #2563EB`, dark `--accent: #60A5FA`; dark filled-button hover becomes `#1D4ED8` so white text stays AA.
- Logo SVGs move from `#0267FE/#68A8FD` to `#2563EB/#60A5FA`.
- Warning *text* uses `--warning-on-tint`; `--warning` remains the tint/border/fill tone. This keeps the orange identity without failing text contrast.
- `GradeBadge` keeps a subtle grade-colored tint/border but uses neutral `--text` for the numeral, so the badge works on both `--surface` and `--surface-raised`.
- Dark `--grade-0` is lifted to `#94A3B8` so the selected grade-0 block keeps AA with `--on-grade`.
- `GradeScale` hover selectors exclude `.is-selected`; selected stays solid.
- Nav uses `--nav-item-height: 36px`, no `!important`, active 600 + inset 2px accent indicator.
- Destructive row actions use a new `AppButton` variant `danger-ghost` (persistent danger text, tinted hover/focus) instead of a global utility class.
- The LLM roster disabled state uses border/background, not whole-card opacity.
- `MetricTile` no longer has hover styling because it is not interactive.
- `AppLayout` resets `.app-main` scroll on route changes.
- `docs/ui-design-system.md` is updated to describe the implemented design; it is a living spec, not an immutable pixel contract.

## Acceptance

- `pnpm --filter web test` passes (0 failures).
- `pnpm --filter web build` passes.
- `pnpm --filter web check:ui-imports` passes.
- Brand test asserts both tokens and logo assets.
- Contrast tests cover dark primary hover, warning text, and GradeBadge compositing.
- DataTable tests cover desktop and phone loading/empty exclusivity.
- GradeScale contract test covers selected + hover precedence.
- `docs/ui-design-system.md` matches the shipped palette, nav metrics, header control treatment, and button hierarchy.
