<script lang="ts">
export function funnelWidth(count: number, max: number): string {
  if (!Number.isFinite(count) || !Number.isFinite(max) || max <= 0) {
    return "0%";
  }

  const percent = Math.round(Math.min(100, Math.max(0, (count / max) * 100)) * 100) / 100;
  return `${percent}%`;
}
</script>

<script setup lang="ts">
import { computed } from "vue";

interface FunnelStage {
  key: string;
  label: string;
  count: number;
  detail?: string;
}

const props = withDefaults(
  defineProps<{
    stages: FunnelStage[];
  }>(),
  {
    stages: () => [],
  },
);

const max = computed(() =>
  props.stages.reduce((current, stage) => {
    const count = Number.isFinite(stage.count) ? stage.count : 0;
    return Math.max(current, count);
  }, 0),
);

const rows = computed(() =>
  props.stages.map((stage) => ({
    ...stage,
    width: funnelWidth(stage.count, max.value),
  })),
);
</script>

<template>
  <div class="cascade-funnel">
    <div v-for="stage in rows" :key="stage.key" class="cascade-funnel__stage">
      <div class="cascade-funnel__meta">
        <span class="cascade-funnel__label">{{ stage.label }}</span>
        <span class="cascade-funnel__numbers">
          <span class="cascade-funnel__count">{{ stage.count }}</span>
          <span v-if="stage.detail" class="cascade-funnel__detail">{{ stage.detail }}</span>
        </span>
      </div>
      <div
        class="cascade-funnel__track"
        role="img"
        :aria-label="`${stage.label}：${stage.count}（${stage.width}）`"
      >
        <div class="cascade-funnel__bar" :style="{ width: stage.width }" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.cascade-funnel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.cascade-funnel__stage {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.cascade-funnel__meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  min-width: 0;
}

.cascade-funnel__label {
  overflow: hidden;
  color: var(--text);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cascade-funnel__numbers {
  display: flex;
  align-items: baseline;
  flex-shrink: 0;
  gap: var(--space-2);
  min-width: 0;
}

.cascade-funnel__count {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.cascade-funnel__detail {
  overflow: hidden;
  color: var(--text-faint);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cascade-funnel__track {
  width: 100%;
  height: 6px;
  overflow: hidden;
  border: 1px solid var(--line);
  background: var(--surface-hover);
}

.cascade-funnel__bar {
  height: 100%;
  background: var(--accent);
}
</style>
