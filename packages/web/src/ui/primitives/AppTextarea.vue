<script setup lang="ts">
import { ElInput } from "element-plus";

withDefaults(
  defineProps<{
    modelValue: string;
    rows?: number;
    maxlength?: number;
    placeholder?: string;
  }>(),
  {
    rows: 4,
    placeholder: "",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

function onUpdate(value: string | number | null | undefined): void {
  emit("update:modelValue", value == null ? "" : String(value));
}
</script>

<template>
  <el-input
    class="app-textarea"
    type="textarea"
    :model-value="modelValue"
    :rows="rows"
    :maxlength="maxlength"
    :placeholder="placeholder"
    @update:model-value="onUpdate"
  />
</template>

<style scoped>
.app-textarea {
  --el-input-border-radius: var(--radius-sm);
  --el-input-bg-color: var(--surface);
  --el-input-border-color: var(--line);
  --el-input-hover-border-color: var(--line-strong);
  --el-input-focus-border-color: var(--accent);
  --el-input-text-color: var(--text);
  --el-input-placeholder-color: var(--text-faint);
}

.app-textarea :deep(.el-textarea__inner) {
  border-radius: var(--radius-sm);
  background: var(--surface);
  box-shadow: 0 0 0 1px var(--line) inset;
  color: var(--text);
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.6;
}

.app-textarea :deep(.el-textarea__inner:hover) {
  box-shadow: 0 0 0 1px var(--line-strong) inset;
}

.app-textarea :deep(.el-textarea__inner:focus) {
  box-shadow: 0 0 0 1px var(--accent) inset;
}
</style>
