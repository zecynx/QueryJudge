<script setup lang="ts">
import { ElForm, type FormInstance, type FormRules } from "element-plus";
import { ref } from "vue";

withDefaults(
  defineProps<{
    model: Record<string, unknown>;
    rules?: FormRules;
    labelPosition?: "top" | "left";
  }>(),
  {
    labelPosition: "top",
  },
);

const formRef = ref<FormInstance>();

function validate(): Promise<boolean> {
  return formRef.value?.validate() ?? Promise.resolve(true);
}

function resetFields(): void {
  formRef.value?.resetFields();
}

defineExpose({ validate, resetFields });
</script>

<template>
  <el-form
    ref="formRef"
    class="app-form"
    :class="`app-form--${labelPosition}`"
    :model="model"
    :rules="rules"
    :label-position="labelPosition"
  >
    <slot />
  </el-form>
</template>

<style scoped>
.app-form {
  --el-form-label-font-size: 12px;
  --el-form-item-margin-bottom: var(--space-4);
}

.app-form :deep(.el-form-item) {
  margin-bottom: var(--space-4);
}

.app-form :deep(.el-form-item__label) {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}

.app-form--top :deep(.el-form-item__label) {
  padding-bottom: var(--space-1);
}

.app-form :deep(.el-form-item__error) {
  padding-top: var(--space-1);
  color: var(--danger);
  font-size: 11px;
  line-height: 1.4;
}
</style>
