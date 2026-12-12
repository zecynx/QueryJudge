import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api/client", () => ({
  api: vi.fn(),
}));

vi.mock("element-plus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("element-plus")>();
  return { ...actual, ElMessage: { warning: vi.fn() } };
});

import { ElMessage } from "element-plus";
import { api } from "./api/client";
import DashboardPage from "./pages/DashboardPage.vue";
import LandingPage from "./pages/LandingPage.vue";
import NewLandingV3Page from "./pages/NewLandingV3Page.vue";
import ProjectEmptyPage from "./pages/ProjectEmptyPage.vue";
import QuerySetsPage from "./pages/QuerySetsPage.vue";
import { projectContextGuard, requireAuthGuard, resolveRoundPath, router } from "./router";
import { useAuthStore } from "./stores/auth";
import { useCurrentProjectStore } from "./stores/currentProject";

const apiMock = vi.mocked(api);
const warningMock = vi.mocked(ElMessage.warning);

function to(path: string) {
  return { path, fullPath: path } as never;
}

beforeEach(async () => {
  setActivePinia(createPinia());
  apiMock.mockReset();
  warningMock.mockClear();
  localStorage.clear();
  // Park on a neutral public route so a later push to the same path is not
  // swallowed as a duplicated navigation (beforeEnter would not re-run).
  await router.push("/login");
});

describe("requireAuthGuard", () => {
  it("allows navigation when /me succeeds", async () => {
    apiMock.mockResolvedValue({
      user: { id: "u1", email: "a@b.com", name: "A", roles: ["tenant_admin"] },
    });

    await expect(requireAuthGuard(to("/projects"), {} as never, {} as never)).resolves.toBe(true);
    expect(apiMock).toHaveBeenCalledWith("/api/auth/me");
  });

  it("redirects to /setup when there are no users yet", async () => {
    apiMock
      .mockRejectedValueOnce(new Error("401"))
      .mockResolvedValueOnce({ needsSetup: true });

    await expect(requireAuthGuard(to("/projects"), {} as never, {} as never)).resolves.toEqual({
      path: "/setup",
    });
  });

  it("redirects to /login with a redirect query when logged out", async () => {
    apiMock
      .mockRejectedValueOnce(new Error("401"))
      .mockResolvedValueOnce({ needsSetup: false });

    await expect(requireAuthGuard(to("/projects"), {} as never, {} as never)).resolves.toEqual({
      path: "/login",
      query: { redirect: "/projects" },
    });
  });

  it("always allows /login and /setup", async () => {
    await expect(requireAuthGuard(to("/login"), {} as never, {} as never)).resolves.toBe(true);
    await expect(requireAuthGuard(to("/setup"), {} as never, {} as never)).resolves.toBe(true);
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("allows the landing page without authentication", async () => {
    await expect(requireAuthGuard(to("/"), {} as never, {} as never)).resolves.toBe(true);
    await expect(requireAuthGuard(to("/landing_bk"), {} as never, {} as never)).resolves.toBe(true);
    await expect(requireAuthGuard(to("/new_landing_v3"), {} as never, {} as never)).resolves.toBe(true);
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("serves the new landing at / and keeps the previous landing at /landing_bk", async () => {
    expect(router.resolve("/").matched.at(-1)?.components?.default).toBe(NewLandingV3Page);
    expect(router.resolve("/landing_bk").matched.at(-1)?.components?.default).toBe(LandingPage);
    await router.push("/new_landing_v3");
    expect(router.currentRoute.value.path).toBe("/");
  });

  it("sees a fresh login within the same tab (negative cache is reset)", async () => {
    // First navigation: unauthenticated, negative result cached.
    apiMock
      .mockRejectedValueOnce(new Error("401"))
      .mockResolvedValueOnce({ needsSetup: false });
    await expect(requireAuthGuard(to("/projects"), {} as never, {} as never)).resolves.toEqual({
      path: "/login",
      query: { redirect: "/projects" },
    });

    // User logs in: /me must be re-fetched and navigation must pass.
    const store = useAuthStore();
    apiMock
      .mockResolvedValueOnce({ user: { id: "u1", email: "a@b.com", name: "A" } })
      .mockResolvedValueOnce({
        user: { id: "u1", email: "a@b.com", name: "A", roles: ["tenant_admin"] },
      });
    await store.login("a@b.com", "password123");

    await expect(requireAuthGuard(to("/projects"), {} as never, {} as never)).resolves.toBe(true);
  });

  it("redirects to /403 when the route requires a role the user lacks", async () => {
    apiMock.mockResolvedValue({
      user: { id: "u1", email: "a@b.com", name: "A", roles: ["rater"] },
    });

    const members = {
      path: "/members",
      fullPath: "/members",
      meta: { roles: ["tenant_admin"] },
    } as never;
    await expect(requireAuthGuard(members, {} as never, {} as never)).resolves.toEqual({
      path: "/403",
    });
  });

  it("redirects raters away from the performance route", async () => {
    apiMock.mockResolvedValue({
      user: { id: "u1", email: "a@b.com", name: "A", roles: ["rater"] },
    });

    const path = "/projects/project-1/performance";
    const performance = {
      path,
      fullPath: path,
      meta: router.resolve(path).meta,
    } as never;
    await expect(requireAuthGuard(performance, {} as never, {} as never)).resolves.toEqual({
      path: "/403",
    });
  });

  it("allows a role-gated route when the user has a required role", async () => {
    apiMock.mockResolvedValue({
      user: { id: "u1", email: "a@b.com", name: "A", roles: ["tenant_admin"] },
    });

    const members = {
      path: "/members",
      fullPath: "/members",
      meta: { roles: ["tenant_admin"] },
    } as never;
    await expect(requireAuthGuard(members, {} as never, {} as never)).resolves.toBe(true);
  });
});

describe("project-scoped routes", () => {
  it("renders the dashboard at /projects/:id instead of redirecting to rounds", async () => {
    mockSessionApi({});

    await router.push("/projects/p1");

    expect(router.currentRoute.value.path).toBe("/projects/p1");
    expect(router.currentRoute.value.matched.at(-1)?.components?.default).toBe(DashboardPage);
  });

  it("has project-scoped queries, rounds, and round detail routes", () => {
    for (const path of ["/projects/p1/queries", "/projects/p1/rounds", "/projects/p1/rounds/r1"]) {
      expect(router.resolve(path).matched.length, path).toBeGreaterThan(0);
    }
  });
});

describe("query sets route", () => {
  it("matches /projects/:id/query-sets to QuerySetsPage", () => {
    const resolved = router.resolve("/projects/p1/query-sets");
    expect(resolved.matched.length).toBeGreaterThan(0);
    expect(resolved.matched.at(-1)?.components?.default).toBe(QuerySetsPage);
  });

  it("is gated to PM/admin via meta.roles", () => {
    const resolved = router.resolve("/projects/p1/query-sets");
    expect(resolved.meta.roles).toEqual(["tenant_admin", "project_manager"]);
  });

  it("forbids raters via requireAuthGuard", async () => {
    apiMock.mockResolvedValue({
      user: { id: "u1", email: "a@b.com", name: "A", roles: ["rater"] },
    });

    const path = "/projects/p1/query-sets";
    const to = {
      path,
      fullPath: path,
      meta: router.resolve(path).meta,
    } as never;
    await expect(requireAuthGuard(to, {} as never, {} as never)).resolves.toEqual({
      path: "/403",
    });
  });
});

describe("resolveRoundPath", () => {
  it("resolves a round to its project-scoped URL via the API", async () => {
    apiMock.mockResolvedValue({ id: "r1", projectId: "p1", name: "R", status: "done" });

    await expect(resolveRoundPath("r1")).resolves.toBe("/projects/p1/rounds/r1");
    expect(apiMock).toHaveBeenCalledWith("/api/rounds/r1");
  });

  it("falls back to /projects when the round cannot be resolved", async () => {
    apiMock.mockRejectedValue(new Error("404"));

    await expect(resolveRoundPath("ghost")).resolves.toBe("/projects");
  });
});

function mockSessionApi(opts: { roles?: string[]; projects?: { id: string; name: string }[] }) {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/auth/me") {
      return Promise.resolve({
        user: { id: "u1", email: "a@b.com", name: "A", roles: opts.roles ?? ["rater"] },
      });
    }
    if (path === "/api/projects") {
      return Promise.resolve({
        projects: opts.projects ?? [
          { id: "p1", name: "One" },
          { id: "p2", name: "Two" },
        ],
      });
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

describe("projectContextGuard", () => {
  it("is registered after requireAuthGuard", () => {
    expect(projectContextGuard).toBeTypeOf("function");
  });

  it("adopts the URL project id as current when it is valid", async () => {
    mockSessionApi({});

    await router.push("/projects/p2/queries");

    expect(router.currentRoute.value.path).toBe("/projects/p2/queries");
    expect(useCurrentProjectStore().currentId).toBe("p2");
    expect(localStorage.getItem("qj:currentProject:u1")).toBe("p2");
  });

  it("redirects a stale project id to the same page of the fallback project and toasts", async () => {
    mockSessionApi({});
    localStorage.setItem("qj:currentProject:u1", "p1");

    await router.push("/projects/ghost/tasks");

    expect(router.currentRoute.value.path).toBe("/projects/p1/tasks");
    expect(warningMock).toHaveBeenCalled();
  });

  it("redirects /tasks to the current project's tasks page", async () => {
    mockSessionApi({});
    localStorage.setItem("qj:currentProject:u1", "p2");

    await router.push("/tasks");

    expect(router.currentRoute.value.path).toBe("/projects/p2/tasks");
  });

  it("renders the empty page at /projects when the tenant has no projects", async () => {
    mockSessionApi({ projects: [] });

    await router.push("/projects");

    expect(router.currentRoute.value.path).toBe("/projects");
    expect(router.currentRoute.value.matched.at(-1)?.components?.default).toBe(ProjectEmptyPage);
  });

  it("redirects /projects to the dashboard for raters", async () => {
    mockSessionApi({ roles: ["rater"] });

    await router.push("/projects");

    expect(router.currentRoute.value.path).toBe("/projects/p1");
  });

  it("redirects /projects to the dashboard for non-raters", async () => {
    mockSessionApi({ roles: ["project_manager"] });

    await router.push("/projects");

    expect(router.currentRoute.value.path).toBe("/projects/p1");
  });
});

describe("project management route", () => {
  it("exists at /settings/projects and is gated to PM/admin", () => {
    const resolved = router.resolve("/settings/projects");
    expect(resolved.matched.length).toBeGreaterThan(0);
    expect(resolved.meta.roles).toEqual(["tenant_admin", "project_manager"]);
  });

  it("forbids raters via requireAuthGuard", async () => {
    apiMock.mockResolvedValue({
      user: { id: "u1", email: "a@b.com", name: "A", roles: ["rater"] },
    });

    const to = {
      path: "/settings/projects",
      fullPath: "/settings/projects",
      meta: router.resolve("/settings/projects").meta,
    } as never;
    await expect(requireAuthGuard(to, {} as never, {} as never)).resolves.toEqual({
      path: "/403",
    });
  });
});

describe("management-only project assets", () => {
  it("gates search sources, golden bank and LLM configs to PM/admin", () => {
    for (const path of [
      "/projects/p1/search-sources",
      "/projects/p1/golden",
      "/projects/p1/llm-configs",
    ]) {
      const resolved = router.resolve(path);
      expect(resolved.matched.length, path).toBeGreaterThan(0);
      expect(resolved.meta.roles, path).toEqual(["tenant_admin", "project_manager"]);
    }
  });

  it("forbids raters from management-only assets via requireAuthGuard", async () => {
    apiMock.mockResolvedValue({
      user: { id: "u1", email: "a@b.com", name: "A", roles: ["rater"] },
    });

    for (const path of [
      "/projects/p1/search-sources",
      "/projects/p1/golden",
      "/projects/p1/llm-configs",
    ]) {
      const to = {
        path,
        fullPath: path,
        meta: router.resolve(path).meta,
      } as never;
      await expect(requireAuthGuard(to, {} as never, {} as never), path).resolves.toEqual({
        path: "/403",
      });
    }
  });
});

describe("my records route", () => {
  it("has a project-scoped my-records route", () => {
    expect(router.resolve("/projects/p1/my").matched.length).toBeGreaterThan(0);
  });
});
