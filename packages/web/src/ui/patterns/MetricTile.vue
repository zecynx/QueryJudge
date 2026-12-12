<script setup lang="ts">
type MetricTone = "default" | "success" | "warning" | "danger";

withDefaults(
  defineProps<{
    label: string;
    value: string | number;
    hint?: string;
    tone?: MetricTone;
  }>(),
  {
    tone: "default",
  },
);
</script>

<template>
  <div class="metric-tile" :class="`metric-tile--${tone}`">
    <span class="metric-tile__label">{{ label }}</span>
    <span class="metric-tile__value">{{ value }}</span>
    <span v-if="hint" class="metric-tile__hint">{{ hint }}</span>
  </div>
</template>

<style scoped>
.metric-tile {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  transition: border-color var(--motion);
}

.metric-tile:hover {
  border-color: var(--line-strong);
}

.metric-tile__label {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.4;
}

.metric-tile__value {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 22px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.2;
}

.metric-tile__hint {
  color: var(--text-faint);
  font-size: 11px;
  line-height: 1.4;
}

.metric-tile--success .metric-tile__value {
  color: var(--success);
}

.metric-tile--warning .metric-tile__value {
  color: var(--warning);
}

.metric-tile--danger .metric-tile__value {
  color: var(--danger);
}
</style>
