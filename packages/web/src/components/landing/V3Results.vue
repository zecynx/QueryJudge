<script setup lang="ts">
const overall = [
  { label: "NDCG@10", from: "0.612", to: "0.658", delta: "+7.5%" },
  { label: "Precision@10", from: "0.74", to: "0.81", delta: "+9.5%" },
  { label: "MRR", from: "0.69", to: "0.72", delta: "+4.3%" },
] as const;

const rows = [
  { query: "无线降噪耳机", ndcg: "0.71", precision: "0.84", mrr: "0.76", delta: "+5.9%", up: true },
  { query: "入耳式降噪耳机", ndcg: "0.66", precision: "0.80", mrr: "0.71", delta: "+7.5%", up: true },
  {
    query: "适合小耳道的无线耳机",
    ndcg: "0.58",
    precision: "0.72",
    mrr: "0.64",
    delta: "-2.0%",
    up: false,
  },
] as const;
</script>

<template>
  <div class="results" role="group" aria-label="示例评测结果">
    <header class="results-head">
      <span class="results-rounds">
        第 1 轮
        <span class="results-arrow" aria-hidden="true">→</span>
        第 2 轮
      </span>
      <span class="results-badge">示例数据</span>
    </header>

    <dl class="results-overall">
      <div v-for="metric in overall" :key="metric.label" class="results-metric">
        <dt>{{ metric.label }}</dt>
        <dd class="results-values">
          <span class="results-from">{{ metric.from }}</span>
          <span class="results-values-arrow" aria-hidden="true">→</span>
          <strong>{{ metric.to }}</strong>
        </dd>
        <dd class="results-delta"><span aria-hidden="true">↑</span> {{ metric.delta }}</dd>
      </div>
    </dl>

    <div class="results-table-wrap">
      <table class="results-table">
        <caption class="results-sr">
          关键词级指标变化
        </caption>
        <thead>
          <tr>
            <th scope="col">关键词</th>
            <th scope="col" aria-label="NDCG@10">
              <span class="results-th-full">NDCG@10</span>
              <span class="results-th-short" aria-hidden="true">NDCG</span>
            </th>
            <th scope="col" aria-label="Precision@10">
              <span class="results-th-full">Precision@10</span>
              <span class="results-th-short" aria-hidden="true">P@10</span>
            </th>
            <th scope="col">MRR</th>
            <th scope="col">环比</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.query">
            <th scope="row">{{ row.query }}</th>
            <td>{{ row.ndcg }}</td>
            <td>{{ row.precision }}</td>
            <td>{{ row.mrr }}</td>
            <td>
              <span class="results-chip" :class="row.up ? 'is-up' : 'is-down'">
                <span aria-hidden="true">{{ row.up ? "↑" : "↓" }}</span>
                {{ row.delta }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <p class="results-note">每个数字都能下钻到判分明细与 AI 理由。</p>
  </div>
</template>

<style scoped>
.results {
  min-width: 0;
  border: 1px solid var(--line-strong);
  background: var(--surface);
}

.results-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 46px;
  padding: 0 18px;
  border-bottom: 1px solid var(--line);
}

.results-rounds {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.results-arrow {
  color: var(--text-faint);
}

.results-badge {
  padding: 2px 6px;
  border: 1px solid var(--line);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.results-overall {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  background: var(--line);
}

.results-metric {
  min-width: 0;
  padding: 20px 18px 18px;
  background: var(--surface);
}

.results-metric dt {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.02em;
}

.results-values {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  margin: 10px 0 0;
  font-family: var(--font-mono);
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.results-from {
  color: var(--text-faint);
  font-size: 14px;
}

.results-values-arrow {
  color: var(--text-faint);
  font-size: 11px;
}

.results-values strong {
  color: var(--text);
  font-size: clamp(30px, 3.2vw, 38px);
  font-weight: 600;
  letter-spacing: -0.035em;
}

.results-delta {
  display: inline-block;
  margin: 8px 0 0;
  color: var(--success);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.results-table-wrap {
  border-top: 1px solid var(--line-strong);
}

.results-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

.results-table th,
.results-table td {
  padding: 12px 14px;
  text-align: right;
  white-space: nowrap;
}

.results-table thead th {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 400;
  letter-spacing: 0.02em;
}

.results-table thead th:first-child,
.results-table tbody th {
  text-align: left;
}

.results-table tbody th,
.results-table tbody td {
  border-top: 1px solid var(--line);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

.results-table tbody th {
  overflow: hidden;
  font-family: var(--font-sans);
  font-size: 14px;
  text-overflow: ellipsis;
}

.results-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.results-chip.is-up {
  color: var(--success);
}

.results-chip.is-down {
  color: var(--danger);
}

.results-note {
  margin: 0;
  padding: 12px 18px;
  border-top: 1px solid var(--line);
  color: var(--text-faint);
  font-size: 11px;
}

.results-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.results-th-short {
  display: none;
}

@media (max-width: 720px) {
  .results-overall {
    grid-template-columns: minmax(0, 1fr);
  }

  .results-metric {
    display: grid;
    grid-template-columns: minmax(80px, 0.9fr) minmax(0, 1.5fr) auto;
    align-items: center;
    gap: 8px;
    padding: 12px 14px;
  }

  .results-values {
    margin: 0;
  }

  .results-values strong {
    font-size: 26px;
  }

  .results-delta {
    margin: 0;
    text-align: right;
  }

  .results-table th,
  .results-table td {
    padding: 10px 5px;
  }

  .results-table thead th {
    overflow: hidden;
    font-size: 12px;
    text-overflow: ellipsis;
  }

  .results-th-full {
    display: none;
  }

  .results-th-short {
    display: inline;
  }

  .results-table tbody th {
    max-width: 0;
    font-size: 12px;
    line-height: 1.45;
    white-space: normal;
  }

  .results-table tbody th,
  .results-table tbody td {
    font-size: 12px;
  }

  .results-table th:nth-child(1) {
    width: 36%;
  }

  .results-table th:nth-child(2) {
    width: 15%;
  }

  .results-table th:nth-child(3) {
    width: 17%;
  }

  .results-table th:nth-child(4) {
    width: 12%;
  }

  .results-table th:nth-child(5) {
    width: 20%;
  }

  .results-chip {
    font-size: 10px;
  }

  .results-note {
    padding: 10px 14px;
  }
}
</style>
