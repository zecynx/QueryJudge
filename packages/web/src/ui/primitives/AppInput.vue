<script setup lang="ts">
import { ElInput } from "element-plus";

withDefaults(
  defineProps<{
    modelValue: string;
    placeholder?: string;
    type?: "text" | "password" | "email";
    disabled?: boolean;
    maxlength?: number;
    clearable?: boolean;
    showPassword?: boolean;
    autocomplete?: string;
  }>(),
  {
    placeholder: "",
    type: "text",
    disabled: false,
    clearable: false,
    showPassword: false,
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
    :clearable="clearable"
    :show-password="showPassword"
    :autocomplete="autocomplete"
    @update:model-value="onUpdate"
  />
</template>

<style scoped>
.app-input {
  --el-input-border-radius: var(--radius-sm);
  --el-input-bg-color: var(--surface);
  --el-input-border-color: var(--line);
  --el-input-hover-border-color: var(--line-strong);
  --el-input-focus-border-color: var(--accent);
}
</style>
