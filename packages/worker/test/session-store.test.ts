import { describe, expect, it } from "vitest";
import { readSessionWithRenewal } from "@queryjudge/core/auth/session";
import type { SessionStore } from "@queryjudge/core/runtime/services";

function stored(lastRenewedAt: number): string {
  return JSON.stringify({ userId: "u1", tenantId: "t1", lastRenewedAt });
}

describe("session store port", () => {
  it("does not rewrite a session inside the hourly renewal window", async () => {
    const writes: string[] = [];
    const store: SessionStore = {
      get: async () => stored(Date.now()),
      put: async () => { writes.push("put"); },
      delete: async () => {},
    };
    const result = await readSessionWithRenewal(store, "tok");
    expect(result?.renewed).toBe(false);
    expect(writes).toHaveLength(0);
  });

  it("keeps the session valid when the renewal write fails", async () => {
    const store: SessionStore = {
      get: async () => stored(0),
      put: async () => { throw new Error("storage write limit"); },
      delete: async () => {},
    };
    const result = await readSessionWithRenewal(store, "tok");
    expect(result?.session).toEqual({ userId: "u1", tenantId: "t1" });
  });
});
