<script setup lang="ts">
</script>

<template>
  <section class="filter-bar">
    <div class="filter-bar__fields">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.filter-bar__fields {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-width: 0;
}

@media (max-width: 959px) {
  .filter-bar {
    align-items: stretch;
    flex-direction: column;
  }
}

@media (max-width: 639px) {
  .filter-bar__fields {
    flex-direction: column;
    align-items: stretch;
  }

  .filter-bar__fields :deep(.el-select),
  .filter-bar__fields :deep(.el-input),
  .filter-bar__fields :deep(.el-date-editor),
  .filter-bar__fields :deep(.el-date-editor--daterange) {
    width: 100%;
    max-width: none;
  }
}
</style>
