import { defineComponent, h } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import type { NavigationGuard } from "vue-router";

import { api } from "./api/client";

// In-memory auth store; populated lazily by requireAuthGuard.
export const authStore: { user: unknown | null; checked: boolean } = {
  user: null,
  checked: false,
};

async function fetchMe(): Promise<boolean> {
  if (authStore.checked) {
    return authStore.user !== null;
  }
  try {
    authStore.user = await api<unknown>("/api/auth/me");
  } catch {
    authStore.user = null;
  }
  authStore.checked = true;
  return authStore.user !== null;
}

// Tasks 9/10 mount real pages onto these routes.
const stub = (name: string) =>
  defineComponent({ name, setup: () => () => h("div", { class: "route-stub" }) });

export const requireAuthGuard: NavigationGuard = async (to) => {
  if (to.path === "/login" || to.path === "/setup") {
    return true;
  }
  if (await fetchMe()) {
    return true;
  }
  return { path: "/login", query: { redirect: to.fullPath } };
};

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", redirect: "/projects" },
    { path: "/login", component: stub("LoginPage") },
    { path: "/setup", component: stub("SetupPage") },
    { path: "/projects", component: stub("ProjectsPage") },
    { path: "/members", component: stub("MembersPage") },
  ],
});

router.beforeEach(requireAuthGuard);
