import { createRouter, createWebHistory } from "vue-router";
import type { NavigationGuard } from "vue-router";

import { api } from "./api/client";
import AppLayout from "./components/AppLayout.vue";
import ArbitrationPage from "./pages/ArbitrationPage.vue";
import ExamPage from "./pages/ExamPage.vue";
import LandingPage from "./pages/LandingPage.vue";
import ForbiddenPage from "./pages/ForbiddenPage.vue";
import GoldenBankPage from "./pages/GoldenBankPage.vue";
import LlmConfigsPage from "./pages/LlmConfigsPage.vue";
import LoginPage from "./pages/LoginPage.vue";
import MembersPage from "./pages/MembersPage.vue";
import PerformancePage from "./pages/PerformancePage.vue";
import ProjectsPage from "./pages/ProjectsPage.vue";
import QueriesPage from "./pages/QueriesPage.vue";
import RatingPage from "./pages/RatingPage.vue";
import RoundDetailPage from "./pages/RoundDetailPage.vue";
import RoundRedirectPage from "./pages/RoundRedirectPage.vue";
import RoundsPage from "./pages/RoundsPage.vue";
import SearchSourcesPage from "./pages/SearchSourcesPage.vue";
import SetupPage from "./pages/SetupPage.vue";
import { useAuthStore } from "./stores/auth";

export const requireAuthGuard: NavigationGuard = async (to) => {
  // Public pages: the landing page, login, and first-user setup.
  if (to.path === "/" || to.path === "/login" || to.path === "/setup") {
    return true;
  }
  const auth = useAuthStore();
  if (await auth.fetchMe()) {
    // Route-level role gate (meta.roles): UX only — the API still enforces
    // 403. A signed-in user lacking every required role gets a clear
    // no-access page instead of an empty, silently-failing page.
    const requiredRoles = to.meta?.roles as string[] | undefined;
    if (requiredRoles && !(auth.user?.roles ?? []).some((role) => requiredRoles.includes(role))) {
      return { path: "/403" };
    }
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
    { path: "/", component: LandingPage },
    { path: "/login", component: LoginPage },
    { path: "/setup", component: SetupPage },
    {
      path: "/",
      component: AppLayout,
      children: [
        { path: "projects", component: ProjectsPage },
        { path: "projects/:id", redirect: (to) => `/projects/${to.params.id}/rounds` },
        { path: "projects/:id/queries", component: QueriesPage },
        { path: "projects/:id/rounds", component: RoundsPage },
        { path: "projects/:id/rounds/:roundId", component: RoundDetailPage },
        { path: "projects/:id/golden", component: GoldenBankPage },
        { path: "projects/:id/search-sources", component: SearchSourcesPage },
        { path: "projects/:id/llm-configs", component: LlmConfigsPage },
        {
          path: "projects/:id/performance",
          component: PerformancePage,
          meta: { roles: ["tenant_admin", "project_manager"] },
        },
        { path: "projects/:id/exam", component: ExamPage },
        { path: "rounds/:roundId", component: RoundRedirectPage },
        { path: "tasks", component: RatingPage },
        { path: "arbitration", component: ArbitrationPage },
        { path: "members", component: MembersPage, meta: { roles: ["tenant_admin"] } },
        { path: "403", component: ForbiddenPage },
      ],
    },
  ],
});

/** Maps a bare round id to its project-scoped URL; unknown or foreign
 * rounds fall back to /projects (which resolves a sensible default). */
export async function resolveRoundPath(roundId: string): Promise<string> {
  try {
    const round = await api<{ projectId: string }>(`/api/rounds/${roundId}`);
    return `/projects/${round.projectId}/rounds/${roundId}`;
  } catch {
    return "/projects";
  }
}

router.beforeEach(requireAuthGuard);
