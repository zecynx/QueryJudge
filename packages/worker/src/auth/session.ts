import type { SessionStore } from "../runtime/services";
import { generateToken } from "./crypto";

const SESSION_KEY_PREFIX = "sess:";
const SESSION_TTL_SECONDS = 604800;
const SESSION_RENEWAL_INTERVAL_MS = 60 * 60 * 1000;

export interface SessionData {
  userId: string;
  tenantId: string;
}

interface StoredSessionData extends SessionData {
  lastRenewedAt?: number;
}

export interface SessionReadResult {
  session: SessionData;
  renewed: boolean;
}

export async function createSession(
  store: SessionStore,
  data: SessionData,
): Promise<string> {
  const token = generateToken();
  const stored: StoredSessionData = { ...data, lastRenewedAt: Date.now() };
  await store.put(`${SESSION_KEY_PREFIX}${token}`, JSON.stringify(stored), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
  return token;
}

export async function readSessionWithRenewal(
  store: SessionStore,
  token: string,
): Promise<SessionReadResult | null> {
  const key = `${SESSION_KEY_PREFIX}${token}`;
  const value = await store.get(key);
  if (value === null) {
    return null;
  }

  const stored = JSON.parse(value) as StoredSessionData;
  const session: SessionData = { userId: stored.userId, tenantId: stored.tenantId };
  const now = Date.now();
  let renewed = false;

  // Renew at most hourly: rewriting on every protected request would amplify
  // writes without extending the session TTL by more than an hour.
  if (now - (stored.lastRenewedAt ?? 0) >= SESSION_RENEWAL_INTERVAL_MS) {
    try {
      const nextStored: StoredSessionData = { ...session, lastRenewedAt: now };
      await store.put(key, JSON.stringify(nextStored), {
        expirationTtl: SESSION_TTL_SECONDS,
      });
      renewed = true;
    } catch (err) {
      // Renewal is best-effort: a backend write limit/failure must not
      // invalidate an otherwise valid session.
      console.error("Failed to renew session", err);
    }
  }

  return { session, renewed };
}

export async function readSession(
  store: SessionStore,
  token: string,
): Promise<SessionData | null> {
  const result = await readSessionWithRenewal(store, token);
  return result?.session ?? null;
}

export async function destroySession(
  store: SessionStore,
  token: string,
): Promise<void> {
  await store.delete(`${SESSION_KEY_PREFIX}${token}`);
}
