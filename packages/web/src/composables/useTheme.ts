import { computed, readonly, ref } from "vue";

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "qj-theme";

/** Dark is the product default; the OS preference is deliberately ignored. */
const currentTheme = ref<Theme>("dark");
let initialized = false;

function readStoredTheme(): Theme | null {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : null;
  } catch {
    return null;
  }
}

export function resolveTheme(stored: string | null): Theme {
  return stored === "light" ? "light" : "dark";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

export function setTheme(theme: Theme): void {
  currentTheme.value = theme;
  applyTheme(theme);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage unavailable: keep the choice for this session.
  }
}

export function initTheme(): void {
  const theme = resolveTheme(readStoredTheme());
  currentTheme.value = theme;
  applyTheme(theme);
  initialized = true;
}

export function toggleTheme(): void {
  if (!initialized) initTheme();
  setTheme(currentTheme.value === "dark" ? "light" : "dark");
}

export function useTheme() {
  if (!initialized) initTheme();
  return {
    theme: readonly(currentTheme),
    isDark: computed(() => currentTheme.value === "dark"),
    setTheme,
    toggleTheme,
  };
}
