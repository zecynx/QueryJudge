<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

const { t, te } = useI18n();

const props = withDefaults(
  defineProps<{
    modelValue: number | null;
    levels: number;
    disabled?: boolean;
  }>(),
  {
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: number];
}>();

const options = computed(() => {
  const levels = Number.isFinite(props.levels) ? Math.max(0, Math.floor(props.levels)) : 0;
  return Array.from({ length: levels }, (_, index) => index);
});

function labelFor(grade: number): string {
  const key = `page.rating.gradeScale${grade}`;
  return te(key) ? t(key) : t("page.rating.gradeFallback", { n: grade });
}

function heatClass(grade: number): string {
  return `grade-${Math.min(3, Math.max(0, grade))}`;
}

function select(grade: number): void {
  if (props.disabled) return;
  emit("update:modelValue", grade);
}
</script>

<template>
  <div class="grade-scale" role="group" :aria-label="t('page.rating.gradeScaleLabel')">
    <button
      v-for="grade in options"
      :key="grade"
      type="button"
      class="grade-scale__button"
      :class="[
        heatClass(grade),
        {
          'is-selected': modelValue === grade,
        },
      ]"
      :aria-pressed="modelValue === grade"
      :disabled="disabled"
      @click="select(grade)"
    >
      <span class="grade-scale__number">{{ grade }}</span>
      <span class="grade-scale__label">{{ labelFor(grade) }}</span>
    </button>
  </div>
</template>

<style scoped>
.grade-scale {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-3);
}

.grade-scale__button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
  min-height: 64px;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--motion),
    background-color var(--motion);
}

.grade-scale__button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.grade-scale__button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.grade-scale__number {
  font-family: var(--font-mono);
  font-size: 20px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 1;
}

.grade-scale__label {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
}

.grade-0,
.grade-1,
.grade-2,
.grade-3 {
  border-color: var(--line-strong);
}

.grade-0:not(.is-selected):hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--grade-0) 48%, var(--line));
  background: color-mix(in srgb, var(--grade-0) 6%, var(--surface));
}

.grade-1:not(.is-selected):hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--grade-1) 48%, var(--line));
  background: color-mix(in srgb, var(--grade-1) 6%, var(--surface));
}

.grade-2:not(.is-selected):hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--grade-2) 48%, var(--line));
  background: color-mix(in srgb, var(--grade-2) 6%, var(--surface));
}

.grade-3:not(.is-selected):hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--grade-3) 48%, var(--line));
  background: color-mix(in srgb, var(--grade-3) 6%, var(--surface));
}

.grade-0 .grade-scale__number {
  color: var(--grade-0);
}

.grade-1 .grade-scale__number {
  color: var(--grade-1);
}

.grade-2 .grade-scale__number {
  color: var(--grade-2);
}

.grade-3 .grade-scale__number {
  color: var(--grade-3);
}

.grade-0.is-selected {
  border-color: var(--grade-0);
  background: var(--grade-0);
}

.grade-1.is-selected {
  border-color: var(--grade-1);
  background: var(--grade-1);
}

.grade-2.is-selected {
  border-color: var(--grade-2);
  background: var(--grade-2);
}

.grade-3.is-selected {
  border-color: var(--grade-3);
  background: var(--grade-3);
}

.is-selected .grade-scale__number,
.is-selected .grade-scale__label {
  color: var(--on-grade);
}

@media (max-width: 959px) {
  .grade-scale {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 639px) {
  .grade-scale {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
