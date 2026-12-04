<script setup lang="ts">
</script>

<template>
  <section class="filter-bar">
    <div class="filter-bar__fields">
      <slot />
    </div>
    <div v-if="$slots.actions" class="filter-bar__actions">
      <slot name="actions" />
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
  border-radius: 0;
  background: var(--surface);
}

.filter-bar__fields {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-width: 0;
}

.filter-bar__actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: var(--space-2);
}

@media (max-width: 960px) {
  .filter-bar {
    align-items: stretch;
    flex-direction: column;
  }

  .filter-bar__actions {
    justify-content: flex-end;
  }
}
</style>
