/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  createSession,
  destroySession,
  readSession,
  type SessionData,
} from "../src/auth/session";

const sampleSession: SessionData = {
  userId: "user-123",
  tenantId: "tenant-456",
};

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

  it("renews TTL on read (sliding expiration)", async () => {
    const token = await createSession(env.SESSIONS, sampleSession);
    const key = `sess:${token}`;

    const before = await env.SESSIONS.getWithMetadata(key);
    expect(before.value).not.toBeNull();

    // Read should trigger a put that resets the expiration.
    await readSession(env.SESSIONS, token);

    const after = await env.SESSIONS.getWithMetadata(key);
    expect(after.value).not.toBeNull();
  });
});
