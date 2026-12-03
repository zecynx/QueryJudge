import { generateToken } from "./crypto";

/** Every API token starts with this scheme-independent prefix. */
export const API_TOKEN_PREFIX = "qj_";

/** Maximum number of active tokens per user (enforced by the management API). */
export const API_TOKEN_LIMIT = 20;

/** Generates a fresh plaintext token and its non-secret display prefix.
 * `token` is 67 characters: "qj_" + 32 random bytes as hex. */
export function generateApiToken(): { token: string; prefix: string } {
  const token = `${API_TOKEN_PREFIX}${generateToken()}`;
  return { token, prefix: token.slice(0, 10) };
}

/** SHA-256 hex digest of the plaintext token, matching the hex style of
 * `generateToken()`. Only the digest is ever persisted or queried. */
export async function hashApiToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
