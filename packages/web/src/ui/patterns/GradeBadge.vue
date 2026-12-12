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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 20px;
  padding: 0 7px;
  border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, currentColor 11%, transparent);
  color: var(--grade-0);
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 1;
}

.grade-0 {
  color: var(--grade-0);
}

.grade-1 {
  color: var(--grade-1);
}

.grade-2 {
  color: var(--grade-2);
}

.grade-3 {
  color: var(--grade-3);
}
</style>
