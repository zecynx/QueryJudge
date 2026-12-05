// AES-256-GCM credential encryption for search-source auth configs (M6) and
// LLM API keys (M7). WebCrypto only — Workers runtime has no Node crypto.
//
// Stored format: enc:v1:<base64(iv)>:<base64(ciphertext+tag)>
// The version prefix allows future key/algorithm rotation.

export class CredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialError";
  }
}

const FORMAT_PREFIX = "enc:v1:";
const IV_LENGTH = 12; // bytes, per NIST recommendation for AES-GCM
const KEY_LENGTH = 32; // bytes = AES-256
const HEX_KEY_RE = /^[0-9a-fA-F]{64}$/;
const BASE64_KEY_RE = /^[A-Za-z0-9+/]{43}=$/; // 32 bytes → 44 chars incl. padding

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function encryptCredential(
  key: CryptoKey,
  plaintext: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `${FORMAT_PREFIX}${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptCredential(
  key: CryptoKey,
  stored: string,
): Promise<string> {
  if (!stored.startsWith(FORMAT_PREFIX)) {
    throw new CredentialError("Malformed credential: unsupported format");
  }
  const body = stored.slice(FORMAT_PREFIX.length);
  const separator = body.indexOf(":");
  const ivB64 = separator === -1 ? "" : body.slice(0, separator);
  const ctB64 = separator === -1 ? "" : body.slice(separator + 1);
  const iv = ivB64 ? base64ToBytes(ivB64) : null;
  const ciphertext = ctB64 ? base64ToBytes(ctB64) : null;
  if (!iv || !ciphertext || iv.length !== IV_LENGTH) {
    throw new CredentialError("Malformed credential: invalid structure");
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      ciphertext,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    // Wrong key or tampered ciphertext — never leak details or input.
    throw new CredentialError("Credential decryption failed");
  }
}

export async function loadCredentialKey(env: {
  CREDENTIAL_KEY?: string;
}): Promise<CryptoKey | null> {
  const raw = env.CREDENTIAL_KEY;
  if (raw === undefined || raw === "") return null;
  let bytes: Uint8Array<ArrayBuffer> | null = null;
  if (HEX_KEY_RE.test(raw)) {
    bytes = new Uint8Array(KEY_LENGTH);
    for (let i = 0; i < KEY_LENGTH; i++) {
      bytes[i] = Number.parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    }
  } else if (BASE64_KEY_RE.test(raw)) {
    bytes = base64ToBytes(raw);
  }
  if (!bytes || bytes.length !== KEY_LENGTH) {
    // Message must not echo the supplied key material.
    throw new CredentialError(
      "Invalid credential key: expected 64-char hex or 44-char base64 encoding of 32 bytes",
    );
  }
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export function maskAuthConfig(auth: {
  type: string;
  name: string;
  value: string;
}): { type: string; name: string; value: string } {
  return {
    type: auth.type,
    name: auth.name,
    value: auth.type === "none" ? "" : "••••",
  };
}
