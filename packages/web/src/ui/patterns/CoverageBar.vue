<script lang="ts">
export function coveragePercent(count: number, total: number): number {
  if (!Number.isFinite(count) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }

  const percent = (count / total) * 100;
  return Math.round(Math.min(100, Math.max(0, percent)) * 100) / 100;
}
</script>

<script setup lang="ts">
import { computed } from "vue";

type CoverageTone = "neutral" | "accent" | "grade-0" | "grade-1" | "grade-2" | "grade-3";

interface CoverageSegment {
  key: string;
  label: string;
  count: number;
  tone?: CoverageTone;
}

const props = withDefaults(
  defineProps<{
    segments: CoverageSegment[];
  }>(),
  {
    segments: () => [],
  },
);

const total = computed(() =>
  props.segments.reduce((sum, segment) => {
    const count = Number.isFinite(segment.count) ? segment.count : 0;
    return sum + Math.max(0, count);
  }, 0),
);

const items = computed(() =>
  props.segments.map((segment) => ({
    ...segment,
    tone: segment.tone ?? "neutral",
    percent: coveragePercent(segment.count, total.value),
  })),
);

const ariaLabel = computed(() => {
  if (items.value.length === 0) return "定稿来源覆盖：无数据";
  return `定稿来源覆盖：${items.value
    .map((segment) => `${segment.label} ${segment.count}（${segment.percent}%）`)
    .join("，")}`;
});
</script>

<template>
  <div class="coverage-bar">
    <div class="coverage-bar__track" role="img" :aria-label="ariaLabel">
      <span
        v-for="segment in items"
        :key="segment.key"
        class="coverage-bar__segment"
        :class="`coverage-bar__segment--${segment.tone}`"
        :style="{ width: `${segment.percent}%` }"
        :title="`${segment.label}：${segment.count}（${segment.percent}%）`"
      />
    </div>
    <ul v-if="items.length > 0" class="coverage-bar__legend" role="list">
      <li v-for="segment in items" :key="segment.key" class="coverage-bar__legend-item">
        <span
          class="coverage-bar__swatch"
          :class="`coverage-bar__swatch--${segment.tone}`"
          aria-hidden="true"
        />
        <span class="coverage-bar__legend-label">{{ segment.label }}</span>
        <span class="coverage-bar__legend-value">{{ segment.count }} · {{ segment.percent }}%</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.coverage-bar {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.coverage-bar__track {
  display: flex;
  width: 100%;
  height: 8px;
  overflow: hidden;
  border: 1px solid var(--line);
  background: var(--surface-hover);
}

.coverage-bar__segment {
  display: block;
  height: 100%;
  min-width: 0;
  background: var(--line-strong);
}

.coverage-bar__segment--accent {
  background: var(--accent);
}

.coverage-bar__segment--grade-0 {
  background: var(--grade-0);
}

.coverage-bar__segment--grade-1 {
  background: var(--grade-1);
}

.coverage-bar__segment--grade-2 {
  background: var(--grade-2);
}

.coverage-bar__segment--grade-3 {
  background: var(--grade-3);
}

.coverage-bar__legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  margin: 0;
  padding: 0;
  list-style: none;
}

.coverage-bar__legend-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.4;
}

.coverage-bar__swatch {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  background: var(--line-strong);
}

.coverage-bar__swatch--accent {
  background: var(--accent);
}

.coverage-bar__swatch--grade-0 {
  background: var(--grade-0);
}

.coverage-bar__swatch--grade-1 {
  background: var(--grade-1);
}

.coverage-bar__swatch--grade-2 {
  background: var(--grade-2);
}

.coverage-bar__swatch--grade-3 {
  background: var(--grade-3);
}

.coverage-bar__legend-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.coverage-bar__legend-value {
  color: var(--text);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
