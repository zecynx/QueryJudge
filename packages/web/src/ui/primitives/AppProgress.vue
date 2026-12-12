<script setup lang="ts">
import { ElProgress } from "element-plus";
import { computed } from "vue";

type ProgressTone = "accent" | "success" | "warning" | "danger";

const props = withDefaults(
  defineProps<{
    value: number;
    tone?: ProgressTone;
    showLabel?: boolean;
    /** Accessible name for the progressbar (screen readers announce it). */
    label?: string;
  }>(),
  {
    tone: "accent",
    showLabel: false,
    label: "进度",
  },
);

const percentage = computed(() => {
  const value = Number.isFinite(props.value) ? props.value : 0;
  return Math.min(100, Math.max(0, value));
});

const color = computed(() => `var(--${props.tone})`);
</script>

<template>
  <el-progress
    class="app-progress"
    :class="`app-progress--${tone}`"
    :percentage="percentage"
    :color="color"
    :show-text="showLabel"
    :stroke-width="6"
    :aria-label="label"
  />
</template>

<style scoped>
.app-progress {
  --el-progress-bg-color: var(--surface-hover);
}

.app-progress :deep(.el-progress-bar__outer),
.app-progress :deep(.el-progress-bar__inner) {
  border-radius: var(--radius-full);
}
</style>
