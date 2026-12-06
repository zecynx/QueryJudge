<script setup lang="ts">
import { useI18n } from "vue-i18n";

const { t } = useI18n();

/** Illustrative round-2 sample; the badge below marks it as sample data. */
const results = [
  { rank: "01", product: "头戴式无线降噪耳机 · 黑色", grade: 3, review: false },
  { rank: "02", product: "入耳式无线降噪耳机 · 白色", grade: 2, review: true },
  { rank: "03", product: "有线降噪耳机 · 3.5mm", grade: 1, review: false },
  { rank: "04", product: "耳机替换耳罩 · 通用", grade: 0, review: false },
] as const;

const metrics = [
  { key: "ndcg", label: "page.landing.heroBoard.ndcg", value: "0.658" },
  { key: "precision", label: "page.landing.heroBoard.precision", value: "0.81" },
  { key: "mrr", label: "page.landing.heroBoard.mrr", value: "0.72" },
] as const;
</script>

<template>
  <aside class="hero-board" :aria-label="t('page.landing.heroBoard.head')">
    <header class="hb-head">
      <span class="hb-live" aria-hidden="true" />
      <span class="hb-head-label">{{ t("page.landing.heroBoard.head") }}</span>
      <span class="hb-sample">{{ t("page.landing.heroBoard.sampleBadge") }}</span>
    </header>

    <div class="hb-query">
      <span class="hb-query-text">{{ t("page.landing.heroBoard.query") }}</span>
      <span class="hb-attrs" aria-hidden="true">
        <span>无线</span>
        <span>降噪</span>
        <span>蓝牙</span>
      </span>
    </div>

    <ol class="hb-results">
      <li
        v-for="(row, index) in results"
        :key="row.rank"
        class="hb-row"
        :class="{ 'hb-row--review': row.review }"
        :style="{ '--row-index': index }"
      >
        <span class="hb-rank" aria-hidden="true">{{ row.rank }}</span>
        <span class="hb-product">{{ row.product }}</span>
        <span v-if="row.review" class="hb-review">{{ t("page.landing.heroBoard.reviewLabel") }}</span>
        <span class="hb-grade" :data-grade="row.grade">{{ row.grade }}</span>
      </li>
    </ol>

    <p class="hb-review-note">
      <span class="hb-review-dot" aria-hidden="true" />
      {{ t("page.landing.heroBoard.reviewNote") }}
    </p>

    <footer class="hb-metrics">
      <span class="hb-metrics-label">{{ t("page.landing.heroBoard.metricsLabel") }}</span>
      <dl class="hb-metric-list">
        <div v-for="metric in metrics" :key="metric.key" class="hb-metric">
          <dt>{{ t(metric.label) }}</dt>
          <dd>{{ metric.value }}</dd>
        </div>
      </dl>
    </footer>
  </aside>
</template>

<style scoped>
.hero-board {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  box-sizing: border-box;
  min-width: 0;
  padding: var(--space-4);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text);
}

.hb-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--line);
}

.hb-live {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  background: var(--success);
}

.hb-head-label {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.02em;
}

.hb-sample {
  margin-left: auto;
  padding: 2px 6px;
  border: 1px solid var(--line);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  line-height: 1.4;
  white-space: nowrap;
}

.hb-query {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 4px 0 2px;
}

.hb-query-text {
  color: var(--text);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.25;
}

.hb-attrs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.hb-attrs span {
  padding: 1px 5px;
  border: 1px solid var(--line);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.6;
}

.hb-results {
  margin: 0;
  padding: 0;
  list-style: none;
}

.hb-row {
  display: grid;
  grid-template-columns: 22px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--line);
  opacity: 0;
  animation: hb-row-in 420ms cubic-bezier(0.2, 0, 0, 1) both;
  animation-delay: calc(var(--row-index) * 90ms + 120ms);
}

.hb-row--review {
  margin-left: -8px;
  padding-left: 6px;
  border-left: 2px solid var(--accent);
  background: var(--surface-raised);
}

.hb-rank {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.hb-product {
  overflow: hidden;
  color: var(--text);
  font-size: 13px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hb-review {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.hb-grade {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid currentColor;
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 1;
}

.hb-grade[data-grade="3"] {
  color: var(--grade-3);
}

.hb-grade[data-grade="2"] {
  color: var(--grade-2);
}

.hb-grade[data-grade="1"] {
  color: var(--grade-1);
}

.hb-grade[data-grade="0"] {
  color: var(--grade-0);
}

.hb-review-note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 6px 8px;
  background: var(--surface-raised);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
}

.hb-review-dot {
  width: 5px;
  height: 5px;
  flex-shrink: 0;
  background: var(--accent);
}

.hb-metrics {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: var(--space-3);
  border-top: 1px solid var(--line-strong);
}

.hb-metrics-label {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
}

.hb-metric-list {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  background: var(--line);
}

.hb-metric {
  min-width: 0;
  padding: 8px 10px;
  background: var(--surface-raised);
}

.hb-metric dt {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  white-space: nowrap;
}

.hb-metric dd {
  margin: 4px 0 0;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 20px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.1;
}

@keyframes hb-row-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (max-width: 520px) {
  .hero-board {
    padding: var(--space-3);
  }

  .hb-query-text {
    font-size: 19px;
  }

  .hb-row {
    grid-template-columns: 18px minmax(0, 1fr) auto;
  }

  .hb-review {
    display: none;
  }

  .hb-review-note {
    font-size: 11px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .hb-row {
    opacity: 1;
    animation: none;
  }
}
</style>
