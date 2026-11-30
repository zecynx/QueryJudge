import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api/client", () => ({
  api: vi.fn(),
}));

import { api } from "./api/client";
import { requireAuthGuard, resolveRoundPath, router } from "./router";
import { useAuthStore } from "./stores/auth";

const apiMock = vi.mocked(api);

function to(path: string) {
  return { path, fullPath: path } as never;
}

beforeEach(() => {
  setActivePinia(createPinia());
  apiMock.mockReset();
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
    expect(apiMock).not.toHaveBeenCalled();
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
  it("redirects /projects/:id to its rounds tab", async () => {
    apiMock.mockResolvedValue({
      user: { id: "u1", email: "a@b.com", name: "A", roles: ["rater"] },
    });

    await router.push("/projects/p1");

    expect(router.currentRoute.value.path).toBe("/projects/p1/rounds");
  });

  it("has project-scoped queries, rounds, and round detail routes", () => {
    for (const path of ["/projects/p1/queries", "/projects/p1/rounds", "/projects/p1/rounds/r1"]) {
      expect(router.resolve(path).matched.length, path).toBeGreaterThan(0);
    }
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
