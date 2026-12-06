import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./client";

describe("api client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resolves parsed JSON on 2xx", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { api } = await import("./client");
    const result = await api<{ ok: boolean }>("/api/auth/me");

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/v1/auth/me",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("sends api() calls to /v1 while keeping the caller-facing path", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    const { api } = await import("./client");
    await api("/api/projects");

    expect(fetchMock.mock.calls[0][0]).toBe("/v1/projects");
  });

  it("throws ApiError with code from error field on non-2xx", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { api } = await import("./client");
    const err = (await api("/api/auth/me").catch((e) => e)) as ApiError;

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.code).toBe("unauthorized");
  });
});
