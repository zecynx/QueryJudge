<script setup lang="ts">
import { useI18n } from "vue-i18n";

const { t } = useI18n();

/** Illustrative round-2 sample; the badge below marks it as sample data. */
const overall = [
  { key: "ndcg", label: "page.landing.heroBoard.ndcg", from: "0.612", to: "0.658", delta: "+7.5%" },
  {
    key: "precision",
    label: "page.landing.heroBoard.precision",
    from: "0.74",
    to: "0.81",
    delta: "+9.5%",
  },
  { key: "mrr", label: "page.landing.heroBoard.mrr", from: "0.69", to: "0.72", delta: "+4.3%" },
] as const;

const rows = [
  {
    query: "无线降噪耳机",
    ndcg: "0.71",
    precision: "0.84",
    mrr: "0.76",
    delta: "+5.9%",
    trend: "up",
  },
  {
    query: "入耳式降噪耳机",
    ndcg: "0.66",
    precision: "0.80",
    mrr: "0.71",
    delta: "+7.5%",
    trend: "up",
  },
  {
    query: "适合小耳道的无线耳机",
    ndcg: "0.58",
    precision: "0.72",
    mrr: "0.64",
    delta: "-2.0%",
    trend: "down",
  },
] as const;
</script>

<template>
  <div class="results-showcase" role="group" :aria-label="t('page.landing.resultsTitle')">
    <header class="rs-head">
      <div class="rs-rounds">
        <span>{{ t("page.landing.resultsRoundA") }}</span>
        <span class="rs-arrow" aria-hidden="true">→</span>
        <span>{{ t("page.landing.resultsRoundB") }}</span>
      </div>
      <span class="rs-sample">{{ t("page.landing.resultsSampleNote") }}</span>
    </header>

    <dl class="rs-overall">
      <div v-for="metric in overall" :key="metric.key" class="rs-metric">
        <dt class="rs-metric-label">{{ t(metric.label) }}</dt>
        <dd class="rs-values">
          <span class="rs-from">{{ metric.from }}</span>
          <span class="rs-values-arrow" aria-hidden="true">→</span>
          <span class="rs-to">{{ metric.to }}</span>
        </dd>
        <dd class="rs-delta rs-delta--up">
          <span aria-hidden="true">↑</span> {{ metric.delta }}
        </dd>
      </div>
    </dl>

    <p class="rs-scroll-hint">{{ t("page.landing.resultsScrollHint") }}</p>

    <div class="rs-table-wrap">
      <table class="rs-table">
        <thead>
          <tr>
            <th scope="col">{{ t("page.landing.resultsQuery") }}</th>
            <th scope="col">{{ t("page.landing.heroBoard.ndcg") }}</th>
            <th scope="col">{{ t("page.landing.heroBoard.precision") }}</th>
            <th scope="col">{{ t("page.landing.heroBoard.mrr") }}</th>
            <th scope="col">{{ t("page.landing.resultsDelta") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.query">
            <th scope="row" class="rs-query">{{ row.query }}</th>
            <td>{{ row.ndcg }}</td>
            <td>{{ row.precision }}</td>
            <td>{{ row.mrr }}</td>
            <td>
              <span
                class="rs-chip"
                :class="row.trend === 'up' ? 'rs-chip--up' : 'rs-chip--down'"
              >
                <span aria-hidden="true">{{ row.trend === "up" ? "↑" : "↓" }}</span>
                {{ row.delta }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.results-showcase {
  min-width: 0;
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text);
}

.rs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--line);
}

.rs-rounds {
  display: flex;
  align-items: baseline;
  gap: 8px;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.rs-arrow {
  color: var(--text-faint);
}

.rs-sample {
  padding: 2px 6px;
  border: 1px solid var(--line);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  line-height: 1.4;
  white-space: nowrap;
}

.rs-overall {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  background: var(--line);
}

.rs-metric {
  min-width: 0;
  padding: var(--space-4);
  background: var(--surface);
}

.rs-metric-label {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.02em;
}

.rs-values {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  margin: 10px 0 0;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.rs-from {
  color: var(--text-faint);
  font-size: 14px;
}

.rs-values-arrow {
  color: var(--text-faint);
  font-size: 11px;
}

.rs-to {
  color: var(--text);
  font-size: clamp(26px, 3vw, 34px);
  font-weight: 600;
  letter-spacing: -0.03em;
}

.rs-delta {
  display: inline-block;
  margin: 8px 0 0;
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.rs-delta--up {
  color: var(--success);
}

.rs-table-wrap {
  overflow-x: auto;
  border-top: 1px solid var(--line-strong);
}

.rs-scroll-hint {
  display: none;
}

.rs-table {
  width: 100%;
  min-width: 620px;
  border-collapse: collapse;
}

.rs-table th,
.rs-table td {
  padding: 10px var(--space-3);
  text-align: right;
  white-space: nowrap;
}

.rs-table thead th {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0.02em;
}

.rs-table thead th:first-child,
.rs-table tbody .rs-query {
  text-align: left;
}

.rs-table tbody th,
.rs-table tbody td {
  border-top: 1px solid var(--line);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

.rs-table tbody .rs-query {
  color: var(--text);
  font-family: var(--font-sans);
  font-size: 14px;
}

.rs-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.rs-chip--up {
  color: var(--success);
}

.rs-chip--down {
  color: var(--danger);
}

@media (max-width: 640px) {
  .rs-metric {
    padding: var(--space-3);
  }

  .rs-head {
    padding: var(--space-3);
  }

  .rs-scroll-hint {
    display: block;
    margin: 0;
    padding: 8px var(--space-3) 0;
    color: var(--text-faint);
    font-family: var(--font-mono);
    font-size: 10px;
    text-align: right;
  }

  .rs-to {
    font-size: 24px;
  }

  /* Keep the round-1 baseline visible: "from → to" is the whole point. */
  .rs-from {
    font-size: 12px;
  }

  .rs-to {
    font-size: 22px;
  }
}
</style>
