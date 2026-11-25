import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: vi.fn(),
}));

import { api } from "../api/client";
import { useAuthStore } from "./auth";

const apiMock = vi.mocked(api);

const ME = {
  user: {
    id: "u1",
    email: "admin@example.com",
    name: "Admin",
    roles: ["tenant_admin"],
  },
};

beforeEach(() => {
  setActivePinia(createPinia());
  apiMock.mockReset();
});

describe("auth store", () => {
  it("fetchMe caches a successful /me result", async () => {
    apiMock.mockResolvedValue(ME);

    const store = useAuthStore();
    expect(await store.fetchMe()).toBe(true);
    expect(await store.fetchMe()).toBe(true);

    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock).toHaveBeenCalledWith("/api/auth/me");
    expect(store.user).toEqual(ME.user);
  });

  it("fetchMe caches a 401 and reports unauthenticated", async () => {
    apiMock.mockRejectedValue(new Error("401"));

    const store = useAuthStore();
    expect(await store.fetchMe()).toBe(false);
    expect(await store.fetchMe()).toBe(false);

    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(store.user).toBeNull();
  });

  it("login posts credentials, then refreshes the user from /me", async () => {
    apiMock
      .mockResolvedValueOnce({ user: { id: "u1", email: "admin@example.com", name: "Admin" } })
      .mockResolvedValueOnce(ME);

    const store = useAuthStore();
    await store.login("admin@example.com", "password123");

    expect(apiMock).toHaveBeenNthCalledWith(1, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@example.com", password: "password123" }),
    });
    // /me is the source of truth for roles after login.
    expect(apiMock).toHaveBeenNthCalledWith(2, "/api/auth/me");
    expect(store.user).toEqual(ME.user);
  });

  it("login leaves the user null when credentials are rejected", async () => {
    apiMock.mockRejectedValue(new Error("401"));

    const store = useAuthStore();
    await expect(store.login("a@b.com", "wrong")).rejects.toThrow("401");
    expect(store.user).toBeNull();
  });

  it("register posts the setup form, then refreshes the user from /me", async () => {
    apiMock.mockResolvedValueOnce({ user: ME.user }).mockResolvedValueOnce(ME);

    const store = useAuthStore();
    await store.register("admin@example.com", "Admin", "password123");

    expect(apiMock).toHaveBeenNthCalledWith(1, "/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@example.com",
        name: "Admin",
        password: "password123",
      }),
    });
    expect(store.user).toEqual(ME.user);
  });

  it("logout destroys the session and clears the user", async () => {
    apiMock.mockResolvedValue(ME);

    const store = useAuthStore();
    await store.fetchMe();
    apiMock.mockResolvedValueOnce({ ok: true });
    await store.logout();

    expect(apiMock).toHaveBeenLastCalledWith("/api/auth/logout", { method: "POST" });
    expect(store.user).toBeNull();
  });

  it("needsSetup reflects GET /api/setup/status", async () => {
    apiMock.mockResolvedValue({ needsSetup: true });

    const store = useAuthStore();
    expect(await store.needsSetup()).toBe(true);
    expect(apiMock).toHaveBeenCalledWith("/api/setup/status");
  });
});
