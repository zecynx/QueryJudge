<script setup lang="ts">
import { ElFormItem } from "element-plus";

defineProps<{
  label?: string;
  prop?: string;
  error?: string;
}>();
</script>

<template>
  <el-form-item class="app-form-item" :label="label" :prop="prop" :error="error">
    <slot />
  </el-form-item>
</template>
