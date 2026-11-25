import { generateToken } from "./crypto";

const SESSION_KEY_PREFIX = "sess:";
const SESSION_TTL_SECONDS = 604800;

export interface SessionData {
  userId: string;
  tenantId: string;
}

export async function createSession(
  kv: KVNamespace,
  data: SessionData,
): Promise<string> {
  const token = generateToken();
  await kv.put(`${SESSION_KEY_PREFIX}${token}`, JSON.stringify(data), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
  return token;
}

export async function readSession(
  kv: KVNamespace,
  token: string,
): Promise<SessionData | null> {
  const key = `${SESSION_KEY_PREFIX}${token}`;
  const value = await kv.get(key);
  if (value === null) {
    return null;
  }

  // Sliding expiration: rewrite the value with a fresh TTL on every hit.
  await kv.put(key, value, { expirationTtl: SESSION_TTL_SECONDS });

  return JSON.parse(value) as SessionData;
}

export async function destroySession(
  kv: KVNamespace,
  token: string,
): Promise<void> {
  await kv.delete(`${SESSION_KEY_PREFIX}${token}`);
}
