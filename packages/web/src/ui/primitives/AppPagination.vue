<script setup lang="ts">
import { ElPagination } from "element-plus";

withDefaults(
  defineProps<{
    currentPage: number;
    pageSize: number;
    total: number;
    layout?: string;
    pageSizes?: number[];
  }>(),
  {
    layout: "prev, pager, next",
    pageSizes: () => [10, 20, 50, 100],
  },
);

const emit = defineEmits<{
  "update:currentPage": [value: number];
  "update:pageSize": [value: number];
}>();

function onCurrentPage(value: number): void {
  emit("update:currentPage", value);
}

function onPageSize(value: number): void {
  emit("update:pageSize", value);
}
</script>

<template>
  <el-pagination
    class="app-pagination"
    :current-page="currentPage"
    :page-size="pageSize"
    :total="total"
    :layout="layout"
    :page-sizes="pageSizes"
    @update:current-page="onCurrentPage"
    @update:page-size="onPageSize"
  />
</template>

<style scoped>
.app-pagination {
  --el-pagination-border-radius: var(--radius-sm);
  --el-pagination-button-bg-color: transparent;
  --el-pagination-hover-color: var(--accent);
  --el-pagination-text-color: var(--text-muted);
  --el-pagination-bg-color: transparent;
  --el-pagination-button-disabled-bg-color: transparent;
  justify-content: flex-end;
}

.app-pagination :deep(.btn-prev),
.app-pagination :deep(.btn-next),
.app-pagination :deep(.el-pager li),
.app-pagination :deep(.el-select__wrapper) {
  border-radius: var(--radius-sm);
}

.app-pagination :deep(.el-pager li.is-active) {
  background: var(--accent-fill);
  color: var(--on-accent);
  font-weight: 600;
}
</style>
