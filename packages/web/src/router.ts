import { defineComponent, h } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import type { NavigationGuard } from "vue-router";

import LoginPage from "./pages/LoginPage.vue";
import SetupPage from "./pages/SetupPage.vue";
import { useAuthStore } from "./stores/auth";

export const requireAuthGuard: NavigationGuard = async (to) => {
  if (to.path === "/login" || to.path === "/setup") {
    return true;
  }
  const auth = useAuthStore();
  if (await auth.fetchMe()) {
    return true;
  }
  // Unauthenticated: point fresh systems at first-user setup.
  const setup = await auth.needsSetup().catch(() => false);
  if (setup) {
    return { path: "/setup" };
  }
  return { path: "/login", query: { redirect: to.fullPath } };
};

// Tasks 10+ mount real pages onto these routes.
const stub = (name: string) =>
  defineComponent({ name, setup: () => () => h("div", { class: "route-stub" }) });

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", redirect: "/projects" },
    { path: "/login", component: LoginPage },
    { path: "/setup", component: SetupPage },
    { path: "/projects", component: stub("ProjectsPage") },
    { path: "/members", component: stub("MembersPage") },
  ],
});

router.beforeEach(requireAuthGuard);
