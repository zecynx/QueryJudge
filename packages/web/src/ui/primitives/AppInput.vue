<script setup lang="ts">
import { ElInput } from "element-plus";

withDefaults(
  defineProps<{
    modelValue: string;
    placeholder?: string;
    type?: "text" | "password";
    disabled?: boolean;
    maxlength?: number;
  }>(),
  {
    placeholder: "",
    type: "text",
    disabled: false,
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
    class="app-input"
    :class="`app-input--${type}`"
    :model-value="modelValue"
    :placeholder="placeholder"
    :type="type"
    :disabled="disabled"
    :maxlength="maxlength"
    @update:model-value="onUpdate"
  />
</template>

<style scoped>
.app-input {
  --el-input-border-radius: 0;
  --el-input-bg-color: var(--surface);
  --el-input-border-color: var(--line);
  --el-input-hover-border-color: var(--line-strong);
  --el-input-focus-border-color: var(--accent);
}
</style>
