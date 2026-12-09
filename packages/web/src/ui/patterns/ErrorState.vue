<script setup lang="ts">
import AppButton from "../primitives/AppButton.vue";

withDefaults(
  defineProps<{
    title: string;
    description?: string;
    retryLabel?: string;
  }>(),
  {
    retryLabel: "重试",
  },
);

const emit = defineEmits<{
  retry: [];
}>();
</script>

<template>
  <section class="error-state" role="alert">
    <div class="error-state__main">
      <h3 class="error-state__title">{{ title }}</h3>
      <p v-if="description" class="error-state__description">{{ description }}</p>
    </div>
    <AppButton
      class="error-state__retry"
      variant="secondary"
      size="sm"
      @click="emit('retry')"
    >
      {{ retryLabel }}
    </AppButton>
  </section>
</template>

<style scoped>
.error-state {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  padding: var(--space-4);
  border: 1px solid var(--line);
  border-left: 3px solid var(--danger);
  background: var(--surface);
}

.error-state__main {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.error-state__title {
  margin: 0;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}

.error-state__description {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.error-state__retry {
  flex-shrink: 0;
}

@media (max-width: 639px) {
  .error-state {
    flex-direction: column;
    align-items: stretch;
  }

  .error-state__retry {
    width: 100%;
  }
}
</style>
