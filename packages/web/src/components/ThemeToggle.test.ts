import { createApp, nextTick, type App as VueApp } from "vue";
import { afterEach, describe, expect, it } from "vitest";

import { i18n } from "../i18n";
import { setTheme } from "../composables/useTheme";
import ThemeToggle from "./ThemeToggle.vue";

const mounted: VueApp[] = [];

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
  document.documentElement.classList.remove("dark");
  localStorage.clear();
});

describe("ThemeToggle", () => {
  it("switches theme and updates its accessible label", async () => {
    setTheme("dark");
    const el = document.createElement("div");
    document.body.appendChild(el);
    const app = createApp(ThemeToggle);
    app.use(i18n);
    app.mount(el);
    mounted.push(app);

    const button = el.querySelector<HTMLButtonElement>(".theme-toggle");
    expect(button).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe(i18n.global.t("theme.toLight"));

    button?.click();
    await nextTick();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("qj-theme")).toBe("light");
    expect(button?.getAttribute("aria-label")).toBe(i18n.global.t("theme.toDark"));
  });
});
