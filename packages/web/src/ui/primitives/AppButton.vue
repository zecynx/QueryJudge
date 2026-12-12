<script setup lang="ts">
import { ElButton } from "element-plus";
import { computed } from "vue";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
type ButtonSize = "sm" | "md";

const props = withDefaults(
  defineProps<{
    variant?: ButtonVariant;
    size?: ButtonSize;
    loading?: boolean;
    disabled?: boolean;
    type?: "button" | "submit";
  }>(),
  {
    variant: "secondary",
    size: "md",
    loading: false,
    disabled: false,
    type: "button",
  },
);

const emit = defineEmits<{
  click: [event: MouseEvent];
}>();

const elType = computed(() => {
  if (props.variant === "primary") return "primary";
  if (props.variant === "danger") return "danger";
  return "default";
});

const elSize = computed(() => (props.size === "sm" ? "small" : "default"));
</script>

<template>
  <el-button
    class="app-button"
    :class="[`app-button--${variant}`, `app-button--${size}`]"
    :type="elType"
    :size="elSize"
    :loading="loading"
    :disabled="disabled"
    :native-type="type"
    @click="emit('click', $event)"
  >
    <slot />
  </el-button>
</template>

<style scoped>
.app-button {
  --el-border-radius-base: var(--radius-sm);
  border-radius: var(--radius-sm);
  font-weight: 500;
}

.app-button--sm {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
}

.app-button--md {
  height: 32px;
  padding: 0 14px;
  font-size: 13px;
}

.app-button--secondary {
  --el-button-bg-color: transparent;
  --el-button-border-color: var(--line-strong);
  --el-button-text-color: var(--text);
  --el-button-hover-bg-color: var(--surface-hover);
  --el-button-hover-border-color: var(--line-strong);
  --el-button-hover-text-color: var(--text);
  --el-button-active-bg-color: var(--surface-hover);
  --el-button-active-border-color: var(--line-strong);
  --el-button-active-text-color: var(--text);
}

.app-button--ghost {
  --el-button-bg-color: transparent;
  --el-button-border-color: transparent;
  --el-button-text-color: var(--text-muted);
  --el-button-hover-bg-color: color-mix(in srgb, var(--text) 7%, transparent);
  --el-button-hover-border-color: var(--line);
  --el-button-hover-text-color: var(--text);
  --el-button-active-bg-color: color-mix(in srgb, var(--text) 11%, transparent);
  --el-button-active-border-color: var(--line-strong);
  --el-button-active-text-color: var(--text);
}

.app-button--primary {
  --el-button-text-color: var(--on-accent);
  --el-button-hover-text-color: var(--on-accent);
  --el-button-active-text-color: var(--on-accent);
}

.app-button--danger {
  --el-button-text-color: var(--on-danger);
  --el-button-hover-text-color: var(--on-danger);
  --el-button-active-text-color: var(--on-danger);
}

.app-button--danger-ghost {
  --el-button-bg-color: transparent;
  --el-button-border-color: transparent;
  --el-button-text-color: var(--danger-on-tint);
  --el-button-hover-bg-color: color-mix(in srgb, var(--danger) 10%, transparent);
  --el-button-hover-border-color: color-mix(in srgb, var(--danger) 28%, transparent);
  --el-button-hover-text-color: var(--danger-on-tint);
  --el-button-active-bg-color: color-mix(in srgb, var(--danger) 16%, transparent);
  --el-button-active-border-color: color-mix(in srgb, var(--danger) 40%, transparent);
  --el-button-active-text-color: var(--danger-on-tint);
}
</style>
