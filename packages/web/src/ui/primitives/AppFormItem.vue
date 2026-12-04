<script setup lang="ts">
import { ElFormItem } from "element-plus";

defineProps<{
  label?: string;
  prop?: string;
  error?: string;
  required?: boolean;
}>();
</script>

<template>
  <el-form-item
    class="app-form-item"
    :label="label"
    :prop="prop"
    :error="error"
    :required="required || undefined"
  >
    <slot />
  </el-form-item>
</template>
