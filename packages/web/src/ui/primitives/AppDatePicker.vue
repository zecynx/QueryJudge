<script setup lang="ts">
import { ElDatePicker } from "element-plus";

type DateRange = [Date, Date];

withDefaults(
  defineProps<{
    modelValue: DateRange | null;
    type?: "daterange";
    startPlaceholder?: string;
    endPlaceholder?: string;
    rangeSeparator?: string;
  }>(),
  {
    type: "daterange",
    startPlaceholder: "",
    endPlaceholder: "",
    rangeSeparator: "-",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: DateRange | null];
}>();

function onUpdate(value: unknown): void {
  if (Array.isArray(value) && value.length === 2) {
    emit("update:modelValue", value as DateRange);
    return;
  }
  emit("update:modelValue", null);
}
</script>

<template>
  <el-date-picker
    class="app-date-picker"
    :model-value="modelValue"
    :type="type"
    :start-placeholder="startPlaceholder"
    :end-placeholder="endPlaceholder"
    :range-separator="rangeSeparator"
    @update:model-value="onUpdate"
  />
</template>

<style>
/* The class lands on Element Plus's root element, which does not receive
 * AppDatePicker's scoped style attribute; keep this rule unscoped. */
.app-date-picker {
  box-sizing: border-box;
}
</style>

<style scoped>
.app-date-picker {
  --el-input-border-radius: var(--radius-sm);
  --el-input-bg-color: var(--surface);
  --el-input-border-color: var(--line);
  --el-input-hover-border-color: var(--line-strong);
  --el-input-focus-border-color: var(--accent);
  --el-input-text-color: var(--text);
  --el-input-placeholder-color: var(--text-faint);
  --el-datepicker-active-color: var(--accent-fill);
  max-width: 280px;
}

.app-date-picker :deep(.el-range-editor.el-input__wrapper) {
  border-radius: var(--radius-sm);
  background: var(--surface);
  box-shadow: 0 0 0 1px var(--line) inset;
}

.app-date-picker :deep(.el-range-editor.el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px var(--line-strong) inset;
}

.app-date-picker :deep(.el-range-editor.is-active) {
  box-shadow: 0 0 0 1px var(--accent) inset;
}
</style>
