import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: vi.fn(),
}));

import { api } from "../api/client";
import { useAuthStore } from "./auth";
import { useCurrentProjectStore } from "./currentProject";

const apiMock = vi.mocked(api);

const PROJECTS = {
  projects: [
    { id: "p1", name: "Project One" },
    { id: "p2", name: "Project Two" },
  ],
};

function signIn(userId: string): void {
  useAuthStore().user = { id: userId, email: `${userId}@x.com`, name: userId, roles: ["rater"] };
}

beforeEach(() => {
  setActivePinia(createPinia());
  apiMock.mockReset();
  localStorage.clear();
});

describe("currentProject store", () => {
  it("loads projects and falls back to the first when nothing is persisted", async () => {
    signIn("u1");
    apiMock.mockResolvedValue(PROJECTS);

    const store = useCurrentProjectStore();
    await store.ensureLoaded();

    expect(apiMock).toHaveBeenCalledWith("/api/projects");
    expect(store.projects).toEqual(PROJECTS.projects);
    expect(store.currentId).toBe("p1");
    expect(store.loaded).toBe(true);
  });

  it("adopts the persisted id when it is still in the list", async () => {
    signIn("u1");
    localStorage.setItem("qj:currentProject:u1", "p2");
    apiMock.mockResolvedValue(PROJECTS);

    const store = useCurrentProjectStore();
    await store.ensureLoaded();

    expect(store.currentId).toBe("p2");
  });

  it("falls back to the first project when the persisted id is stale", async () => {
    signIn("u1");
    localStorage.setItem("qj:currentProject:u1", "ghost");
    apiMock.mockResolvedValue(PROJECTS);

    const store = useCurrentProjectStore();
    await store.ensureLoaded();

    expect(store.currentId).toBe("p1");
  });

  it("sets currentId to null when the tenant has no projects", async () => {
    signIn("u1");
    apiMock.mockResolvedValue({ projects: [] });

    const store = useCurrentProjectStore();
    await store.ensureLoaded();

    expect(store.currentId).toBeNull();
    expect(store.loaded).toBe(true);
  });

  it("persists per user: switching accounts does not leak the previous user's project", async () => {
    signIn("u1");
    apiMock.mockResolvedValue(PROJECTS);
    const store = useCurrentProjectStore();
    await store.ensureLoaded();
    store.setCurrent("p2");
    expect(store.currentId).toBe("p2");

    // Same browser, different account: p2 must not carry over.
    signIn("u2");
    store.reset();
    await store.ensureLoaded();

    expect(store.currentId).toBe("p1");
  });

  it("setCurrent writes localStorage under qj:currentProject:<userId>", () => {
    signIn("u1");
    const store = useCurrentProjectStore();

    store.setCurrent("p2");

    expect(store.currentId).toBe("p2");
    expect(localStorage.getItem("qj:currentProject:u1")).toBe("p2");
    expect(localStorage.getItem("qj:currentProject:u2")).toBeNull();
  });

  it("ensureLoaded is idempotent once loaded", async () => {
    signIn("u1");
    apiMock.mockResolvedValue(PROJECTS);

    const store = useCurrentProjectStore();
    await store.ensureLoaded();
    await store.ensureLoaded();

    expect(apiMock).toHaveBeenCalledTimes(1);
  });
});
