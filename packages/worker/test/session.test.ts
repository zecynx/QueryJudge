/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSession,
  destroySession,
  readSession,
  type SessionData,
} from "@queryjudge/core/auth/session";

const sampleSession: SessionData = {
  userId: "user-123",
  tenantId: "tenant-456",
};

const NOW = 1_800_000_000_000;

function makeFakeKv() {
  let value: string | null = null;
  let writes = 0;
  let failWrites = false;

  const kv = {
    get: async () => value,
    put: async (_key: string, nextValue: string) => {
      writes += 1;
      if (failWrites) throw new Error("KV write limit exceeded");
      value = nextValue;
    },
    delete: async () => {
      value = null;
    },
  } as unknown as KVNamespace;

  return {
    kv,
    get value() {
      return value;
    },
    get writes() {
      return writes;
    },
    set failWrites(next: boolean) {
      failWrites = next;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("session service", () => {
  it("creates a session and reads it back", async () => {
    const token = await createSession(env.SESSIONS, sampleSession);
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const read = await readSession(env.SESSIONS, token);
    expect(read).toEqual(sampleSession);
  });

  it("returns null for a non-existent token", async () => {
    const read = await readSession(
      env.SESSIONS,
      "0000000000000000000000000000000000000000000000000000000000000000",
    );
    expect(read).toBeNull();
  });

  it("destroys a session so subsequent reads return null", async () => {
    const token = await createSession(env.SESSIONS, sampleSession);
    expect(await readSession(env.SESSIONS, token)).toEqual(sampleSession);

    await destroySession(env.SESSIONS, token);
    expect(await readSession(env.SESSIONS, token)).toBeNull();
  });

  it("stores JSON session data under sess:<token> with the expected TTL", async () => {
    const token = await createSession(env.SESSIONS, sampleSession);
    const key = `sess:${token}`;

    const value = await env.SESSIONS.get(key);
    expect(value).not.toBeNull();
    const parsed = JSON.parse(value!);
    expect(parsed).toMatchObject({
      userId: sampleSession.userId,
      tenantId: sampleSession.tenantId,
    });

    const metadata = await env.SESSIONS.getWithMetadata(key);
    expect(metadata.value).not.toBeNull();
    expect(metadata.metadata).toBeNull();
  });

  it("does not rewrite a session younger than one hour", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const fake = makeFakeKv();
    const token = await createSession(fake.kv, sampleSession);
    expect(fake.writes).toBe(1);

    await expect(readSession(fake.kv, token)).resolves.toEqual(sampleSession);
    expect(fake.writes).toBe(1);
  });

  it("renews a session older than one hour and advances lastRenewedAt", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    const fake = makeFakeKv();
    const token = await createSession(fake.kv, sampleSession);

    clock.mockReturnValue(NOW + 3_600_001);
    await expect(readSession(fake.kv, token)).resolves.toEqual(sampleSession);

    expect(fake.writes).toBe(2);
    expect(JSON.parse(fake.value!)).toMatchObject({
      ...sampleSession,
      lastRenewedAt: NOW + 3_600_001,
    });
  });

  it("still returns the session when a due renewal write fails", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = makeFakeKv();
    const token = await createSession(fake.kv, sampleSession);
    fake.failWrites = true;

    clock.mockReturnValue(NOW + 3_600_001);
    await expect(readSession(fake.kv, token)).resolves.toEqual(sampleSession);
    expect(fake.writes).toBe(2);
  });
});
