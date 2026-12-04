<script setup lang="ts">
import { ElTabPane, ElTabs } from "element-plus";

interface AppTabItem {
  key: string;
  label: string;
}

defineProps<{
  modelValue: string;
  items: AppTabItem[];
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

function onUpdate(value: string | number): void {
  emit("update:modelValue", String(value));
}
</script>

<template>
  <el-tabs class="app-tabs" :model-value="modelValue" @update:model-value="onUpdate">
    <el-tab-pane
      v-for="item in items"
      :key="item.key"
      :label="item.label"
      :name="item.key"
    />
  </el-tabs>
</template>

<style scoped>
.app-tabs {
  --el-border-color-light: var(--line);
  --el-text-color-regular: var(--text-muted);
  --el-color-primary: var(--accent);
}

.app-tabs :deep(.el-tabs__header) {
  margin-bottom: var(--space-4);
}

.app-tabs :deep(.el-tabs__item) {
  height: 36px;
  font-size: 13px;
}

.app-tabs :deep(.el-tabs__nav-wrap::after) {
  height: 1px;
  background-color: var(--line);
}
</style>
