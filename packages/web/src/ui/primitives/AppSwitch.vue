<script setup lang="ts">
import { ElSwitch } from "element-plus";

withDefaults(
  defineProps<{
    modelValue: boolean;
    disabled?: boolean;
    loading?: boolean;
  }>(),
  {
    disabled: false,
    loading: false,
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
  <el-switch
    class="app-switch"
    :model-value="modelValue"
    :disabled="disabled"
    :loading="loading"
    @update:model-value="onUpdate"
  />
</template>

<style scoped>
.app-switch {
  --el-switch-on-color: var(--accent-fill);
  --el-switch-off-color: var(--line-strong);
}

.app-switch :deep(.el-switch__core) {
  border-radius: var(--radius-full);
}

.app-switch :deep(.el-switch__action) {
  border-radius: var(--radius-full);
}
</style>
