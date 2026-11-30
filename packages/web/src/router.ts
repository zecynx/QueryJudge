import { createRouter, createWebHistory } from "vue-router";
import type { NavigationGuard } from "vue-router";

import AppLayout from "./components/AppLayout.vue";
import ArbitrationPage from "./pages/ArbitrationPage.vue";
import ExamPage from "./pages/ExamPage.vue";
import GoldenBankPage from "./pages/GoldenBankPage.vue";
import LlmConfigsPage from "./pages/LlmConfigsPage.vue";
import LoginPage from "./pages/LoginPage.vue";
import MembersPage from "./pages/MembersPage.vue";
import PerformancePage from "./pages/PerformancePage.vue";
import ProjectsPage from "./pages/ProjectsPage.vue";
import ProjectDetailPage from "./pages/ProjectDetailPage.vue";
import RatingPage from "./pages/RatingPage.vue";
import RoundDetailPage from "./pages/RoundDetailPage.vue";
import SearchSourcesPage from "./pages/SearchSourcesPage.vue";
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

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", redirect: "/projects" },
    { path: "/login", component: LoginPage },
    { path: "/setup", component: SetupPage },
    {
      path: "/",
      component: AppLayout,
      children: [
        { path: "projects", component: ProjectsPage },
        { path: "projects/:id", component: ProjectDetailPage },
        { path: "projects/:id/golden", component: GoldenBankPage },
        { path: "projects/:id/search-sources", component: SearchSourcesPage },
        { path: "projects/:id/llm-configs", component: LlmConfigsPage },
        { path: "projects/:id/performance", component: PerformancePage },
        { path: "projects/:id/exam", component: ExamPage },
        { path: "tasks", component: RatingPage },
        { path: "arbitration", component: ArbitrationPage },
        { path: "rounds/:id", component: RoundDetailPage },
        { path: "members", component: MembersPage },
      ],
    },
  ],
});

router.beforeEach(requireAuthGuard);
