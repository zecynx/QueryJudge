<script setup lang="ts">
import { ElAlert } from "element-plus";

type AlertType = "success" | "warning" | "error" | "info";

withDefaults(
  defineProps<{
    type?: AlertType;
    title: string;
    closable?: boolean;
  }>(),
  {
    type: "info",
    closable: true,
  },
);

const emit = defineEmits<{
  close: [];
}>();

function onClose(): void {
  emit("close");
}
</script>

<template>
  <el-alert
    class="app-alert"
    :class="`app-alert--${type}`"
    :type="type"
    :title="title"
    :closable="closable"
    @close="onClose"
  >
    <template v-if="$slots.default || $slots.actions" #default>
      <slot />
      <div v-if="$slots.actions" class="app-alert__actions">
        <slot name="actions" />
      </div>
    </template>
  </el-alert>
</template>

<style scoped>
.app-alert {
  --el-alert-border-radius-base: 0;
  --el-alert-title-font-size: 13px;
  --el-alert-description-font-size: 12px;
  --el-alert-padding: var(--space-3) var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}

.app-alert--success {
  border-left: 3px solid var(--success);
}

.app-alert--warning {
  border-left: 3px solid var(--warning);
}

.app-alert--error {
  border-left: 3px solid var(--danger);
}

.app-alert--info {
  border-left: 3px solid var(--info);
}

.app-alert :deep(.el-alert__title) {
  color: var(--text);
  font-weight: 600;
  line-height: 1.4;
}

.app-alert :deep(.el-alert__description) {
  margin-top: var(--space-1);
  color: var(--text-muted);
  line-height: 1.6;
}

.app-alert__actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
</style>
