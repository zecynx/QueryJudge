import { describe, expect, it, vi } from "vitest";
import {
  createDemoPasswordHasher,
  selectPasswordHasher,
} from "../src/auth/password-hasher";
import type { PasswordHasher } from "../src/runtime/services";

describe("createDemoPasswordHasher", () => {
  it("hashes with PBKDF2-SHA256 at 1,000 iterations and verifies", async () => {
    const hasher = createDemoPasswordHasher();
    const hash = await hasher.hash("demo2026");
    expect(hash).toMatch(/^pbkdf2-sha256\$1000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    await expect(hasher.verify(hash, "demo2026")).resolves.toBe(true);
    await expect(hasher.verify(hash, "wrong")).resolves.toBe(false);
  });

  it("uses a fresh salt for each hash", async () => {
    const hasher = createDemoPasswordHasher();
    const [a, b] = await Promise.all([
      hasher.hash("demo2026"),
      hasher.hash("demo2026"),
    ]);
    expect(a).not.toBe(b);
    await expect(hasher.verify(a, "demo2026")).resolves.toBe(true);
    await expect(hasher.verify(b, "demo2026")).resolves.toBe(true);
  });

  it("fails closed on malformed hashes", async () => {
    const hasher = createDemoPasswordHasher();
    for (const hash of [
      "",
      "demo-no-login",
      "pbkdf2-sha256$1000$zz$00",
      "pbkdf2-sha256$abc$00$11",
      "pbkdf2-sha256$1000$00$11",
    ]) {
      await expect(hasher.verify(hash, "demo2026")).resolves.toBe(false);
    }
  });

  it("rejects truncated PBKDF2 hashes even with the correct password", async () => {
    const hasher = createDemoPasswordHasher();
    const hash = await hasher.hash("demo2026");
    const [prefix, iterations, salt, digest] = hash.split("$");

    for (const truncated of [
      `${prefix}$${iterations}$${salt}$${digest.slice(0, -2)}`,
      `${prefix}$${iterations}$${salt}$${digest.slice(0, 2)}`,
    ]) {
      await expect(hasher.verify(truncated, "demo2026")).resolves.toBe(false);
    }
  });

  it("rejects out-of-range iteration counts without throwing", async () => {
    const hasher = createDemoPasswordHasher();
    const hash = await hasher.hash("demo2026");
    const [prefix, , salt, digest] = hash.split("$");

    for (const iterations of ["10001", "1000000", "4294967296"]) {
      const malformed = `${prefix}$${iterations}$${salt}$${digest}`;
      await expect(hasher.verify(malformed, "demo2026")).resolves.toBe(false);
    }
  });

  it("delegates legacy argon2 hashes to the fallback verifier", async () => {
    const legacyVerify = vi.fn(
      async (hash: string, password: string) =>
        hash === "$argon2id$legacy" && password === "demo2026",
    );
    const hasher = createDemoPasswordHasher({ legacyVerify });

    await expect(hasher.verify("$argon2id$legacy", "demo2026")).resolves.toBe(true);
    await expect(hasher.verify("$argon2id$legacy", "wrong")).resolves.toBe(false);
    expect(legacyVerify).toHaveBeenCalledTimes(2);

    const pbkdf2 = await hasher.hash("demo2026");
    legacyVerify.mockClear();
    await expect(hasher.verify(pbkdf2, "demo2026")).resolves.toBe(true);
    expect(legacyVerify).not.toHaveBeenCalled();
  });

  it("fails closed when the legacy verifier throws", async () => {
    const hasher = createDemoPasswordHasher({
      legacyVerify: async () => {
        throw new Error("bad hash");
      },
    });
    await expect(hasher.verify("$argon2id$broken", "demo2026")).resolves.toBe(false);
  });
});

describe("selectPasswordHasher", () => {
  const strong: PasswordHasher = {
    async hash(password: string): Promise<string> {
      return `$argon2id$strong$${password}`;
    },
    async verify(hash: string, password: string): Promise<boolean> {
      return hash === `$argon2id$strong$${password}`;
    },
  };

  it("returns the strong hasher outside demo mode", () => {
    expect(selectPasswordHasher(false, strong)).toBe(strong);
  });

  it("returns the PBKDF2 hasher in demo mode with legacy fallback", async () => {
    const hasher = selectPasswordHasher(true, strong);
    const hash = await hasher.hash("demo2026");
    expect(hash.startsWith("pbkdf2-sha256$1000$")).toBe(true);
    await expect(hasher.verify(hash, "demo2026")).resolves.toBe(true);
    await expect(
      hasher.verify("$argon2id$strong$demo2026", "demo2026"),
    ).resolves.toBe(true);
  });
});
