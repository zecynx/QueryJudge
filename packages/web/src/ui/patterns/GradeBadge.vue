<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{
  grade: number;
  max: number;
}>();

const gradeClass = computed(() => {
  const grade = Number.isFinite(props.grade) ? Math.round(props.grade) : 0;
  return `grade-${Math.min(3, Math.max(0, grade))}`;
});

const label = computed(() => `${props.grade}/${props.max}`);
</script>

<template>
  <span class="grade-badge" :class="gradeClass" :aria-label="`相关度 ${label}`">
    <span class="grade-badge__value">{{ label }}</span>
  </span>
</template>

<style scoped>
.grade-badge {
  --grade-tone: var(--grade-0);

  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 20px;
  padding: 0 7px;
  border: 1px solid color-mix(in srgb, var(--grade-tone) 32%, transparent);
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--grade-tone) 10%, transparent);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 1;
}

.grade-0 {
  --grade-tone: var(--grade-0);
}

.grade-1 {
  --grade-tone: var(--grade-1);
}

.grade-2 {
  --grade-tone: var(--grade-2);
}

.grade-3 {
  --grade-tone: var(--grade-3);
}
</style>
