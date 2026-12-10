<script setup lang="ts">
import { ElOption, ElSelect } from "element-plus";

interface AppSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

withDefaults(
  defineProps<{
    modelValue: string | string[];
    options: AppSelectOption[];
    placeholder?: string;
    multiple?: boolean;
    disabled?: boolean;
    filterable?: boolean;
    allowCreate?: boolean;
    clearable?: boolean;
    /** Accessible name for the combobox. Falls back to the placeholder. */
    ariaLabel?: string;
  }>(),
  {
    placeholder: "",
    multiple: false,
    disabled: false,
    filterable: false,
    allowCreate: false,
    clearable: false,
    ariaLabel: "",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string | string[]];
}>();

function onUpdate(value: unknown): void {
  if (Array.isArray(value)) {
    emit(
      "update:modelValue",
      value.map((item) => String(item)),
    );
    return;
  }

  emit("update:modelValue", value == null ? "" : String(value));
}
</script>

<template>
  <el-select
    class="app-select"
    :model-value="modelValue"
    :placeholder="placeholder"
    :multiple="multiple"
    :disabled="disabled"
    :filterable="filterable"
    :allow-create="allowCreate"
    :clearable="clearable"
    :aria-label="ariaLabel || placeholder || undefined"
    @update:model-value="onUpdate"
  >
    <el-option
      v-for="option in options"
      :key="option.value"
      :label="option.label"
      :value="option.value"
      :disabled="option.disabled"
    />
  </el-select>
</template>

<style scoped>
.app-select {
  --el-select-border-color-hover: var(--line-strong);
  --el-select-input-focus-border-color: var(--accent);
}
</style>
