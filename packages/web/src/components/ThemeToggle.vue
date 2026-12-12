<script setup lang="ts">
import { Moon, Sunny } from "@element-plus/icons-vue";
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import { useTheme } from "../composables/useTheme";

const { isDark, toggleTheme } = useTheme();
const { t } = useI18n();

const label = computed(() => (isDark.value ? t("theme.toLight") : t("theme.toDark")));
</script>

<template>
  <button
    class="theme-toggle"
    type="button"
    :aria-label="label"
    :title="label"
    @click="toggleTheme"
  >
    <Moon v-if="isDark" class="theme-toggle__icon" />
    <Sunny v-else class="theme-toggle__icon" />
  </button>
</template>

<style scoped>
.theme-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition:
    background var(--motion),
    border-color var(--motion),
    color var(--motion);
}

.theme-toggle:hover {
  background: var(--surface-hover);
  border-color: var(--line-strong);
  color: var(--text);
}

.theme-toggle:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.theme-toggle__icon {
  width: 15px;
  height: 15px;
}
</style>
