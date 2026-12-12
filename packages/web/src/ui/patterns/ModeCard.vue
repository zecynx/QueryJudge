<script setup lang="ts">
type Mode = "llm_cascade" | "llm_panel" | "human_llm" | "human";

interface ModeMeta {
  label: string;
  value: string;
}

const props = withDefaults(
  defineProps<{
    mode: Mode;
    title: string;
    description: string;
    meta: ModeMeta[];
    selected: boolean;
    disabled?: boolean;
    disabledReason?: string;
  }>(),
  {
    disabled: false,
    disabledReason: "",
  },
);

const emit = defineEmits<{
  select: [mode: Mode];
}>();

function onSelect(): void {
  if (props.disabled) return;
  emit("select", props.mode);
}
</script>

<template>
  <button
    type="button"
    class="mode-card"
    :class="{
      'mode-card--selected': selected,
      'mode-card--disabled': disabled,
    }"
    :aria-pressed="selected"
    :aria-disabled="disabled ? 'true' : 'false'"
    :disabled="disabled"
    @click="onSelect"
  >
    <span class="mode-card__head">
      <span class="mode-card__title">{{ title }}</span>
      <span v-if="selected" class="mode-card__state">已选</span>
    </span>
    <span class="mode-card__description">{{ description }}</span>
    <span v-if="meta.length > 0" class="mode-card__meta">
      <span v-for="item in meta" :key="item.label" class="mode-card__meta-item">
        <span class="mode-card__meta-label">{{ item.label }}</span>
        <span class="mode-card__meta-value">{{ item.value }}</span>
      </span>
    </span>
    <span v-if="disabled && disabledReason" class="mode-card__disabled-reason">
      {{ disabledReason }}
    </span>
  </button>
</template>

<style scoped>
.mode-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--motion),
    background-color var(--motion);
}

.mode-card:hover:not(:disabled) {
  border-color: var(--line-strong);
  background: var(--surface-hover);
}

.mode-card:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.mode-card--selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.mode-card--disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.mode-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.mode-card__title {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.mode-card__state {
  color: var(--accent-on-tint);
  font-size: 11px;
  font-weight: 500;
}

.mode-card__description {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
}

.mode-card__meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(72px, 1fr));
  gap: var(--space-2);
  margin-top: var(--space-1);
}

.mode-card__meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.mode-card__meta-label {
  color: var(--text-faint);
  font-size: 10px;
  line-height: 1.4;
}

.mode-card__meta-value {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
}

.mode-card__disabled-reason {
  padding-top: var(--space-2);
  border-top: 1px solid var(--line);
  color: var(--warning-on-tint);
  font-size: 11px;
  line-height: 1.5;
}
</style>
