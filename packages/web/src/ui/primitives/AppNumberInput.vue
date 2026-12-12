<script setup lang="ts">
import { ElInputNumber } from "element-plus";

withDefaults(
  defineProps<{
    modelValue?: number;
    min?: number;
    max?: number;
    step?: number;
    stepStrictly?: boolean;
    size?: "small" | "default";
    placeholder?: string;
    disabled?: boolean;
  }>(),
  {
    modelValue: undefined,
    min: -Infinity,
    max: Infinity,
    step: 1,
    stepStrictly: false,
    size: "default",
    placeholder: "",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: number | undefined];
  change: [value: number | undefined];
}>();

function normalize(value: number | null | undefined): number | undefined {
  return value === null ? undefined : value;
}

function onUpdate(value: number | null | undefined): void {
  emit("update:modelValue", normalize(value));
}

function onChange(value: number | null | undefined): void {
  emit("change", normalize(value));
}
</script>

<template>
  <el-input-number
    class="app-number-input"
    :model-value="modelValue"
    :min="min"
    :max="max"
    :step="step"
    :step-strictly="stepStrictly"
    :size="size"
    :placeholder="placeholder"
    :disabled="disabled"
    @update:model-value="onUpdate"
    @change="onChange"
  />
</template>

<style scoped>
.app-number-input {
  --el-input-border-radius: var(--radius-sm);
  --el-input-bg-color: var(--surface);
  --el-input-border-color: var(--line);
  --el-input-text-color: var(--text);
  --el-input-hover-border-color: var(--line-strong);
  --el-input-focus-border-color: var(--accent);
  --el-disabled-bg-color: var(--surface-raised);
  width: 100%;
}

.app-number-input :deep(.el-input__wrapper) {
  border-radius: var(--radius-sm);
}

.app-number-input :deep(.el-input-number__decrease),
.app-number-input :deep(.el-input-number__increase) {
  border-color: var(--line);
  background: var(--surface-raised);
  color: var(--text-muted);
}

.app-number-input :deep(.el-input-number__decrease:hover),
.app-number-input :deep(.el-input-number__increase:hover) {
  color: var(--accent);
}
</style>
