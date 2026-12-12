<script setup lang="ts">
import { ElCheckbox } from "element-plus";

withDefaults(
  defineProps<{
    modelValue: boolean;
    label?: string;
    disabled?: boolean;
  }>(),
  {
    label: "",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

function onUpdate(value: string | number | boolean): void {
  emit("update:modelValue", Boolean(value));
}
</script>

<template>
  <el-checkbox
    class="app-checkbox"
    :model-value="modelValue"
    :disabled="disabled"
    @update:model-value="onUpdate"
  >
    {{ label }}
  </el-checkbox>
</template>

<style scoped>
.app-checkbox {
  --el-checkbox-checked-bg-color: var(--accent-fill);
  --el-checkbox-checked-input-border-color: var(--accent-fill);
  --el-checkbox-checked-icon-color: var(--on-accent);
  --el-checkbox-checked-text-color: var(--text);
  --el-checkbox-input-border-color-hover: var(--accent);
  --el-checkbox-text-color: var(--text);
  --el-checkbox-border-radius: var(--radius-xs);
  height: 24px;
  font-size: 13px;
}
</style>
