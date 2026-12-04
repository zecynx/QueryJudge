<script setup lang="ts">
import { ElPopconfirm } from "element-plus";

withDefaults(
  defineProps<{
    title: string;
    confirmButtonText?: string;
    cancelButtonText?: string;
    width?: string | number;
    disabled?: boolean;
  }>(),
  {
    confirmButtonText: "",
    cancelButtonText: "",
    width: 150,
    disabled: false,
  },
);

const emit = defineEmits<{
  confirm: [];
}>();

function onConfirm(): void {
  emit("confirm");
}
</script>

<template>
  <el-popconfirm
    class="app-popconfirm"
    :title="title"
    :confirm-button-text="confirmButtonText || undefined"
    :cancel-button-text="cancelButtonText || undefined"
    :width="width"
    :disabled="disabled"
    @confirm="onConfirm"
  >
    <template #reference>
      <slot />
    </template>
  </el-popconfirm>
</template>
