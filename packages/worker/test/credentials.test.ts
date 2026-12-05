/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it } from "vitest";
import {
  CredentialError,
  decryptCredential,
  encryptCredential,
  loadCredentialKey,
  maskAuthConfig,
} from "@queryjudge/core/crypto/credentials";

const HEX_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
// base64 encoding of the same 32 bytes as HEX_KEY.
const B64_KEY = "ASNFZ4mrze8BI0VniavN7wEjRWeJq83vASNFZ4mrze8=";

function tamper(stored: string): string {
  // Flip one character inside the ciphertext segment to another valid
  // base64 character, preserving length and structure.
  const idx = stored.lastIndexOf(":") + 1;
  const replacement = stored[idx] === "A" ? "B" : "A";
  return stored.slice(0, idx) + replacement + stored.slice(idx + 1);
}

describe("credentials", () => {
  describe("encrypt/decrypt", () => {
    it("round-trips a plaintext", async () => {
      const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
      const stored = await encryptCredential(key, "sk-super-secret-token");
      expect(stored).toMatch(/^enc:v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
      expect(await decryptCredential(key, stored)).toBe(
        "sk-super-secret-token",
      );
    });

    it("handles unicode and empty plaintext", async () => {
      const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
      expect(await decryptCredential(key, await encryptCredential(key, "")))
        .toBe("");
      const unicode = "密钥 •••• 🔑";
      expect(await decryptCredential(key, await encryptCredential(key, unicode)))
        .toBe(unicode);
    });

    it("produces distinct ciphertexts for the same plaintext", async () => {
      const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
      const a = await encryptCredential(key, "same");
      const b = await encryptCredential(key, "same");
      expect(a).not.toBe(b);
      expect(await decryptCredential(key, a)).toBe("same");
      expect(await decryptCredential(key, b)).toBe("same");
    });

    it("rejects tampered ciphertext", async () => {
      const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
      const stored = await encryptCredential(key, "payload");
      await expect(decryptCredential(key, tamper(stored))).rejects.toThrow(
        CredentialError,
      );
    });

    it("rejects ciphertext encrypted under a different key", async () => {
      const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
      const other = (await loadCredentialKey({
        CREDENTIAL_KEY:
          "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      }))!;
      const stored = await encryptCredential(key, "payload");
      await expect(decryptCredential(other, stored)).rejects.toThrow(
        CredentialError,
      );
    });

    it("rejects malformed stored values", async () => {
      const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
      const bad = [
        "plain-text-value",
        "enc:v2:AAAA:BBBB",
        "enc:v1:",
        "enc:v1:AAAA",
        "enc:v1:AAAA:",
        "enc:v1:not-base64!!!:BBBB",
        "enc:v1:AA:BBBB", // iv decodes to 1 byte, must be 12
      ];
      for (const stored of bad) {
        await expect(decryptCredential(key, stored)).rejects.toThrow(
          CredentialError,
        );
      }
    });

    it("does not echo attacker-controlled input in error messages", async () => {
      const key = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
      try {
        await decryptCredential(key, "my-secret-input-123");
        expect.unreachable("decrypt should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(CredentialError);
        expect((err as Error).message).not.toContain("my-secret-input-123");
      }
    });
  });

  describe("loadCredentialKey", () => {
    it("returns null when not configured", async () => {
      expect(await loadCredentialKey({})).toBeNull();
      expect(await loadCredentialKey({ CREDENTIAL_KEY: undefined }))
        .toBeNull();
      expect(await loadCredentialKey({ CREDENTIAL_KEY: "" })).toBeNull();
    });

    it("loads a 64-char hex key", async () => {
      const key = await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY });
      expect(key).not.toBeNull();
      expect(key!.type).toBe("secret");
      expect(key!.algorithm.name).toBe("AES-GCM");
    });

    it("loads a 44-char base64 key", async () => {
      const key = await loadCredentialKey({ CREDENTIAL_KEY: B64_KEY });
      expect(key).not.toBeNull();
      expect(key!.algorithm.name).toBe("AES-GCM");
    });

    it("treats hex and base64 encodings of the same bytes as interchangeable", async () => {
      const fromHex = (await loadCredentialKey({ CREDENTIAL_KEY: HEX_KEY }))!;
      const fromB64 = (await loadCredentialKey({ CREDENTIAL_KEY: B64_KEY }))!;
      const stored = await encryptCredential(fromHex, "cross-format");
      expect(await decryptCredential(fromB64, stored)).toBe("cross-format");
    });

    it("rejects invalid keys without echoing them", async () => {
      const bad = [
        "deadbeef", // too short hex
        "z123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", // invalid hex char
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde", // 63 chars
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0", // 65 chars
        "ASNFZ4mrze8BI0VniavN7wEjRWeJq83vASNFZ4mrze8", // 43 chars
        "ASNFZ4mrze8BI0VniavN7wEjRWeJq83vASNFZ4mrze8==", // 45 chars
        "not a key at all!!!!",
        "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=", // decodes to 26 bytes
      ];
      for (const value of bad) {
        try {
          await loadCredentialKey({ CREDENTIAL_KEY: value });
          expect.unreachable(`should have rejected key: ${value}`);
        } catch (err) {
          expect(err).toBeInstanceOf(CredentialError);
          expect((err as Error).message).not.toContain(value);
        }
      }
    });
  });

  describe("maskAuthConfig", () => {
    it("masks the value and preserves type and name", () => {
      const masked = maskAuthConfig({
        type: "bearer",
        name: "Authorization",
        value: "super-secret-token-123",
      });
      expect(masked).toEqual({
        type: "bearer",
        name: "Authorization",
        value: "••••",
      });
    });

    it("masked value contains no substring of the original", () => {
      const original = "super-secret-token-123";
      const masked = maskAuthConfig({
        type: "header",
        name: "X-Api-Key",
        value: original,
      });
      for (let i = 0; i < original.length; i++) {
        for (let j = i + 1; j <= original.length; j++) {
          expect(masked.value).not.toContain(original.slice(i, j));
        }
      }
    });

    it("returns an empty value for type none", () => {
      expect(maskAuthConfig({ type: "none", name: "", value: "" })).toEqual({
        type: "none",
        name: "",
        value: "",
      });
    });
  });
});
