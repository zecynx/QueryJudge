<script setup lang="ts">
import { computed } from "vue";

// Blind integrity: unknown attributes (for example a round id or task kind)
// must not fall through to the shell's DOM.
defineOptions({ inheritAttrs: false });

const props = defineProps<{
  kind: "rating" | "arbitration";
  completed: number;
  total?: number;
}>();

const kindLabel = computed(() => (props.kind === "rating" ? "标注" : "仲裁"));

const progressLabel = computed(() => {
  if (typeof props.total === "number" && props.total > 0) {
    return `已完成 ${props.completed} / ${props.total}`;
  }
  return `已完成 ${props.completed}`;
});
</script>

<template>
  <section class="task-shell" :class="`task-shell--${kind}`">
    <header class="task-shell__header">
      <div class="task-shell__status">
        <span class="task-shell__kind">{{ kindLabel }}</span>
        <span class="task-shell__progress">{{ progressLabel }}</span>
      </div>
      <div v-if="$slots.header" class="task-shell__header-extra">
        <slot name="header" />
      </div>
    </header>

    <div class="task-shell__body">
      <slot />
    </div>

    <footer v-if="$slots.footer" class="task-shell__footer">
      <slot name="footer" />
    </footer>
  </section>
</template>

<style scoped>
.task-shell {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
  min-width: 0;
}

.task-shell__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--line);
}

.task-shell__status {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
}

.task-shell__kind {
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.task-shell__progress {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.task-shell__header-extra {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.task-shell__body {
  min-width: 0;
}

.task-shell__footer {
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

@media (max-width: 639px) {
  .task-shell__header {
    flex-direction: column;
    align-items: stretch;
  }

  .task-shell__status {
    flex-wrap: wrap;
  }

  .task-shell__header-extra {
    width: 100%;
  }
}
</style>
