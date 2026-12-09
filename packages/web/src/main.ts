import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import ElementPlus from "element-plus";
import "element-plus/dist/index.css";
import "element-plus/theme-chalk/dark/css-vars.css";
import "./ui/tokens.css";
import "./ui/layout.css";
import "./ui/theme.css";
import { createPinia } from "pinia";
import { createApp } from "vue";

import App from "./App.vue";
import { initTheme } from "./composables/useTheme";
import { i18n } from "./i18n";
import { router } from "./router";

initTheme();

createApp(App).use(createPinia()).use(ElementPlus).use(router).use(i18n).mount("#app");
