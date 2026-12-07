import { computed, readonly, ref } from "vue";

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "qj-theme";

const currentTheme = ref<Theme>("light");
let initialized = false;

function readStoredTheme(): Theme | null {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : null;
  } catch {
    return null;
  }
}

function systemPrefersDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false;
}

export function resolveTheme(stored: string | null, systemDark: boolean): Theme {
  if (stored === "light" || stored === "dark") return stored;
  return systemDark ? "dark" : "light";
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
  const theme = resolveTheme(readStoredTheme(), systemPrefersDark());
  currentTheme.value = theme;
  applyTheme(theme);
  if (initialized) return;
  initialized = true;

  const query = window.matchMedia?.("(prefers-color-scheme: dark)");
  if (!query?.addEventListener) return;
  query.addEventListener("change", (event) => {
    if (readStoredTheme()) return;
    const next: Theme = event.matches ? "dark" : "light";
    currentTheme.value = next;
    applyTheme(next);
  });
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
