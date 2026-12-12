import { createRouter, createWebHistory } from "vue-router";
import type { NavigationGuard } from "vue-router";
import { ElMessage } from "element-plus";

import { api } from "./api/client";
import AppLayout from "./components/AppLayout.vue";
import { i18n } from "./i18n";
import ApiTokensPage from "./pages/ApiTokensPage.vue";
import ArbitrationPage from "./pages/ArbitrationPage.vue";
import DashboardPage from "./pages/DashboardPage.vue";
import ExamPage from "./pages/ExamPage.vue";
import LandingPage from "./pages/LandingPage.vue";
import NewLandingV3Page from "./pages/NewLandingV3Page.vue";
import ForbiddenPage from "./pages/ForbiddenPage.vue";
import GoldenBankPage from "./pages/GoldenBankPage.vue";
import LlmConfigsPage from "./pages/LlmConfigsPage.vue";
import LoginPage from "./pages/LoginPage.vue";
import MembersPage from "./pages/MembersPage.vue";
import MyRecordsPage from "./pages/MyRecordsPage.vue";
import PerformancePage from "./pages/PerformancePage.vue";
import ProjectEmptyPage from "./pages/ProjectEmptyPage.vue";
import ProjectManagementPage from "./pages/ProjectManagementPage.vue";
import QueriesPage from "./pages/QueriesPage.vue";
import QuerySetsPage from "./pages/QuerySetsPage.vue";
import RatingPage from "./pages/RatingPage.vue";
import RoundDetailPage from "./pages/RoundDetailPage.vue";
import RoundRedirectPage from "./pages/RoundRedirectPage.vue";
import RoundsPage from "./pages/RoundsPage.vue";
import SearchSourcesPage from "./pages/SearchSourcesPage.vue";
import SetupPage from "./pages/SetupPage.vue";
import { useAuthStore } from "./stores/auth";
import { useCurrentProjectStore } from "./stores/currentProject";

export const requireAuthGuard: NavigationGuard = async (to) => {
  // Public pages: the landing page, login, and first-user setup.
  if (
    to.path === "/" ||
    to.path === "/landing_bk" ||
    to.path === "/new_landing_v3" ||
    to.path === "/login" ||
    to.path === "/setup"
  ) {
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

/** Reconciles the URL's project id with the currentProject store (URL wins):
 * a valid :id is adopted as current; a stale or foreign id (deleted project,
 * wiped demo data, another tenant) redirects to the same section of the
 * fallback project with a toast. Runs after requireAuthGuard. */
export const projectContextGuard: NavigationGuard = async (to) => {
  if (!to.path.startsWith("/projects/")) return true;
  const projectId = to.params.id as string | undefined;
  if (!projectId) return true;

  const cp = useCurrentProjectStore();
  await cp.ensureLoaded();

  if (cp.projects.some((p) => p.id === projectId)) {
    if (cp.currentId !== projectId) {
      cp.setCurrent(projectId);
    }
    return true;
  }

  ElMessage.warning(i18n.global.t("layout.projectInvalid"));
  if (cp.currentId) {
    const rest = to.path.slice(`/projects/${projectId}`.length);
    return { path: `/projects/${cp.currentId}${rest}`, query: to.query, replace: true };
  }
  return { path: "/projects", replace: true };
};

/** Entry-point resolution for URLs that carry no project id: sends the user
 * to their current project (or the empty state when the tenant has none).
 * Every role lands on the run dashboard; the dashboard branches by role. */
async function resolveProjectHome(section: "tasks" | "arbitration" | "home") {
  const cp = useCurrentProjectStore();
  await cp.ensureLoaded();
  if (!cp.currentId) {
    return section === "home" ? true : "/projects";
  }
  if (section !== "home") {
    return `/projects/${cp.currentId}/${section}`;
  }
  return `/projects/${cp.currentId}`;
}

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", component: NewLandingV3Page },
    { path: "/landing_bk", component: LandingPage },
    { path: "/new_landing_v3", redirect: "/" },
    { path: "/login", component: LoginPage },
    { path: "/setup", component: SetupPage },
    {
      path: "/",
      component: AppLayout,
      children: [
        // Renders ProjectEmptyPage only when the tenant has no projects;
        // otherwise beforeEnter redirects into the current project.
        { path: "projects", component: ProjectEmptyPage, beforeEnter: () => resolveProjectHome("home") },
        { path: "projects/:id", component: DashboardPage },
        { path: "projects/:id/tasks", component: RatingPage },
        { path: "projects/:id/arbitration", component: ArbitrationPage },
        { path: "projects/:id/my", component: MyRecordsPage },
        { path: "projects/:id/queries", component: QueriesPage },
        {
          path: "projects/:id/query-sets",
          component: QuerySetsPage,
          meta: { roles: ["tenant_admin", "project_manager"] },
        },
        { path: "projects/:id/rounds", component: RoundsPage },
        { path: "projects/:id/rounds/:roundId", component: RoundDetailPage },
        { path: "projects/:id/golden", component: GoldenBankPage, meta: { roles: ["tenant_admin", "project_manager"] } },
        { path: "projects/:id/search-sources", component: SearchSourcesPage, meta: { roles: ["tenant_admin", "project_manager"] } },
        { path: "projects/:id/llm-configs", component: LlmConfigsPage, meta: { roles: ["tenant_admin", "project_manager"] } },
        {
          path: "projects/:id/performance",
          component: PerformancePage,
          meta: { roles: ["tenant_admin", "project_manager"] },
        },
        { path: "projects/:id/exam", component: ExamPage },
        {
          path: "settings/projects",
          component: ProjectManagementPage,
          meta: { roles: ["tenant_admin", "project_manager"] },
        },
        { path: "settings/tokens", component: ApiTokensPage },
        { path: "rounds/:roundId", component: RoundRedirectPage },
        // Legacy desk URLs: forward into the current project.
        { path: "tasks", component: ProjectEmptyPage, beforeEnter: () => resolveProjectHome("tasks") },
        { path: "arbitration", component: ProjectEmptyPage, beforeEnter: () => resolveProjectHome("arbitration") },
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
router.beforeEach(projectContextGuard);
