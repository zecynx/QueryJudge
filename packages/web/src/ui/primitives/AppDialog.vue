<script setup lang="ts">
import { ElDialog } from "element-plus";

withDefaults(
  defineProps<{
    modelValue: boolean;
    title: string;
    width?: string;
    closeOnClickModal?: boolean;
  }>(),
  {
    width: "560px",
    closeOnClickModal: true,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();
</script>

<template>
  <el-dialog
    class="app-dialog"
    :model-value="modelValue"
    :title="title"
    :width="width"
    :close-on-click-modal="closeOnClickModal"
    @close="emit('update:modelValue', false)"
  >
    <slot />
    <template v-if="$slots.footer" #footer>
      <slot name="footer" />
    </template>
  </el-dialog>
</template>

<style scoped>
.app-dialog {
  --el-dialog-bg-color: var(--surface-raised);
  --el-dialog-border-radius: 0;
  --el-dialog-padding-primary: var(--space-6);
  border: 1px solid var(--line);
}

.app-dialog :deep(.el-dialog__header) {
  margin-right: 0;
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--line);
}

.app-dialog :deep(.el-dialog__title) {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.app-dialog :deep(.el-dialog__body) {
  padding: var(--space-4) 0;
  color: var(--text-muted);
}

.app-dialog :deep(.el-dialog__footer) {
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
}
</style>
