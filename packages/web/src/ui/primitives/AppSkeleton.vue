<script setup lang="ts">
import { ElSkeleton, ElSkeletonItem } from "element-plus";
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    rows?: number;
    height?: number;
  }>(),
  {
    rows: 3,
    height: 14,
  },
);

const rowCount = computed(() => Math.max(1, Math.floor(props.rows)));
const rowHeight = computed(() => `${Math.max(1, props.height)}px`);
</script>

<template>
  <el-skeleton class="app-skeleton" animated>
    <template #template>
      <div class="app-skeleton__rows">
        <el-skeleton-item
          v-for="row in rowCount"
          :key="row"
          variant="p"
          class="app-skeleton__row"
          :style="{ height: rowHeight }"
        />
      </div>
    </template>
  </el-skeleton>
</template>

<style scoped>
.app-skeleton__rows {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.app-skeleton__row {
  width: 100%;
  border-radius: var(--radius-sm);
  background-color: var(--surface-hover);
}
</style>
