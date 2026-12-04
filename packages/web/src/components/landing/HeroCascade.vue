<script setup lang="ts">
import { useI18n } from "vue-i18n";

const { t } = useI18n();

/** Static sample: round 2 of the demo dataset. Every number is illustrative
 * and matches the report section further down the page. */
const triggers = [
  { key: "confidence", label: "page.landing.heroCascade.confidence", count: 102 },
  { key: "slice", label: "page.landing.heroCascade.slice", count: 41 },
  { key: "audit", label: "page.landing.heroCascade.audit", count: 23 },
] as const;
</script>

<template>
  <aside class="hero-cascade" :aria-label="t('page.landing.heroCascade.head')">
    <header class="hc-head">
      <span class="hc-live" aria-hidden="true" />
      <span class="hc-head-label">{{ t("page.landing.heroCascade.head") }}</span>
      <span class="hc-head-count">{{ t("page.landing.heroCascade.pairs") }}</span>
    </header>

    <div class="hc-flow">
      <div class="hc-stage">
        <div class="hc-line">
          <span class="hc-label">{{ t("page.landing.heroCascade.fullVolume") }}</span>
          <span class="hc-number">1,284</span>
        </div>
        <div class="hc-track" aria-hidden="true">
          <span class="hc-fill hc-fill--full" style="--fill: 100%" />
        </div>
      </div>

      <div class="hc-stage">
        <div class="hc-line">
          <span class="hc-label">{{ t("page.landing.heroCascade.singleVote") }}</span>
          <span class="hc-number">1,118<span class="hc-pct">87%</span></span>
        </div>
        <div class="hc-track" aria-hidden="true">
          <span class="hc-fill hc-fill--accent" style="--fill: 87%" />
        </div>
      </div>

      <div class="hc-stage">
        <div class="hc-line">
          <span class="hc-label">{{ t("page.landing.heroCascade.escalated") }}</span>
          <span class="hc-number">166<span class="hc-pct">13%</span></span>
        </div>
        <div class="hc-track" aria-hidden="true">
          <span class="hc-fill hc-fill--escalated" style="--fill: 13%" />
        </div>
        <ul class="hc-triggers">
          <li v-for="trigger in triggers" :key="trigger.key">
            <span class="hc-trigger-label">{{ t(trigger.label) }}</span>
            <span class="hc-trigger-count">{{ trigger.count }}</span>
          </li>
        </ul>
      </div>
    </div>

    <div class="hc-branch">
      <div class="hc-branch-source">
        <span class="hc-label">{{ t("page.landing.heroCascade.fallback") }}</span>
        <span class="hc-branch-count">166</span>
      </div>
      <div class="hc-outcomes">
        <div class="hc-outcome">
          <span class="hc-label">{{ t("page.landing.heroCascade.twoVote") }}</span>
          <span class="hc-outcome-count">147</span>
        </div>
        <div class="hc-outcome">
          <span class="hc-label">{{ t("page.landing.heroCascade.arbitration") }}</span>
          <span class="hc-outcome-count hc-outcome-count--human">19</span>
        </div>
      </div>
    </div>

    <div class="hc-savings">
      <span class="hc-label">{{ t("page.landing.heroCascade.tokenSaved") }}</span>
      <span class="hc-savings-value">64%</span>
    </div>

    <p class="hc-reason">
      <span class="hc-reason-label">{{ t("page.landing.heroCascade.reasonLabel") }}</span>
      <span class="hc-reason-text">{{ t("page.landing.heroCascade.reason") }}</span>
    </p>
  </aside>
</template>

<style scoped>
.hero-cascade {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  box-sizing: border-box;
  min-width: 0;
  padding: var(--space-4);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text);
}

.hc-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--line);
}

.hc-live {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  background: var(--success);
}

.hc-head-label {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.02em;
}

.hc-head-count {
  margin-left: auto;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.hc-flow {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding-left: 18px;
}

.hc-flow::before {
  position: absolute;
  top: 6px;
  bottom: 6px;
  left: 3px;
  width: 1px;
  background: var(--line);
  content: "";
}

.hc-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.hc-stage::before {
  position: absolute;
  top: 5px;
  left: -18px;
  width: 7px;
  height: 7px;
  background: var(--line-strong);
  content: "";
}

.hc-stage:first-child::before {
  background: var(--accent);
}

.hc-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  min-width: 0;
}

.hc-label {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hc-number {
  flex-shrink: 0;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 20px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.1;
}

.hc-pct {
  margin-left: 6px;
  color: var(--text-faint);
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0;
}

.hc-track {
  width: 100%;
  height: 6px;
  overflow: hidden;
  border: 1px solid var(--line);
  background: var(--surface-hover);
}

.hc-fill {
  display: block;
  width: var(--fill);
  height: 100%;
  transform-origin: left center;
  animation: hc-fill-in 640ms cubic-bezier(0.2, 0, 0, 1) both;
}

.hc-fill--full {
  background: var(--line-strong);
}

.hc-fill--accent {
  background: var(--accent);
}

.hc-fill--escalated {
  background: var(--text-faint);
}

.hc-triggers {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin: 2px 0 0;
  padding: 0;
  list-style: none;
}

.hc-triggers li {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  color: var(--text-faint);
  font-size: 11px;
}

.hc-triggers li + li {
  padding-left: 10px;
  border-left: 1px solid var(--line);
}

.hc-trigger-count {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.hc-branch {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.3fr);
  gap: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
}

.hc-branch-source {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.hc-branch-count {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 22px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 1.1;
}

.hc-outcomes {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.hc-outcome {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
  padding-bottom: 4px;
  border-bottom: 1px solid var(--line);
}

.hc-outcome:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.hc-outcome-count {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.hc-outcome-count--human {
  color: var(--grade-1);
}

.hc-savings {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 8px 10px;
  border-left: 2px solid var(--accent);
  background: var(--surface-raised);
}

.hc-savings-value {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 26px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1;
}

.hc-reason {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  margin: 0;
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
  line-height: 1.6;
}

.hc-reason-label {
  flex-shrink: 0;
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
}

.hc-reason-text {
  min-width: 0;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  overflow-wrap: anywhere;
}

@keyframes hc-fill-in {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}

@media (max-width: 520px) {
  .hc-branch {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-2);
  }
}

@media (prefers-reduced-motion: reduce) {
  .hc-fill {
    animation: none;
  }
}
</style>
