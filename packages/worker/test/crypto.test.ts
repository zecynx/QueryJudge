/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/adapters/cloudflare/passwords";
import { generateToken } from "@queryjudge/core/auth/crypto";

describe("crypto", () => {
  it("hashes and verifies a password", async () => {
    const hash = await hashPassword("s3cret");
    expect(await verifyPassword(hash, "s3cret")).toBe(true);
    expect(await verifyPassword(hash, "wrong")).toBe(false);
  });

  it("produces different hashes for the same password", async () => {
    const hash1 = await hashPassword("s3cret");
    const hash2 = await hashPassword("s3cret");
    expect(hash1).not.toBe(hash2);
  });

  it("generates 64-character hex tokens", () => {
    const token1 = generateToken();
    const token2 = generateToken();
    expect(token1).toMatch(/^[0-9a-f]{64}$/);
    expect(token2).toMatch(/^[0-9a-f]{64}$/);
    expect(token1).not.toBe(token2);
  });
});
