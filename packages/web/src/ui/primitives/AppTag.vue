<script setup lang="ts">
import { ElTag } from "element-plus";
import { computed } from "vue";

type TagTone = "neutral" | "accent" | "success" | "warning" | "danger";
type TagSize = "sm" | "md";

const props = withDefaults(
  defineProps<{
    tone?: TagTone;
    size?: TagSize;
  }>(),
  {
    tone: "neutral",
    size: "sm",
  },
);

const elType = computed(() => {
  switch (props.tone) {
    case "accent":
      return "primary";
    case "success":
      return "success";
    case "warning":
      return "warning";
    case "danger":
      return "danger";
    default:
      return "info";
  }
});

const elSize = computed(() => (props.size === "sm" ? "small" : "default"));
</script>

<template>
  <el-tag
    class="app-tag"
    :class="[`app-tag--${tone}`, `app-tag--${size}`]"
    :type="elType"
    :size="elSize"
    effect="plain"
  >
    <slot />
  </el-tag>
</template>

<style scoped>
.app-tag {
  --el-tag-border-radius: var(--radius-xs);
  border-radius: var(--radius-xs);
  font-weight: 500;
  letter-spacing: 0.01em;
}

.app-tag--sm {
  height: 20px;
  padding: 0 6px;
  font-size: 11px;
}

.app-tag--md {
  height: 24px;
  padding: 0 8px;
  font-size: 12px;
}
</style>
