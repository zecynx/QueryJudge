import { describe, expect, it } from "vitest";
import { createPasswordHasher } from "../src/adapters/passwords";

// Generated with node-argon2 (same argon2id parameters) on 2026-12-05.
const CROSS_IMPL_HASH =
  "$argon2id$v=19$m=65536,t=3,p=1$MDEyMzQ1Njc4OWFiY2RlZg$b7F3faozoUf0sKEnVs+CfJ2tG7Xwrgr88cy612shric";

describe("node password hasher", () => {
  it("verifies a hash produced by another argon2id implementation", async () => {
    const hasher = createPasswordHasher();
    await expect(hasher.verify(CROSS_IMPL_HASH, "demo2026")).resolves.toBe(true);
    await expect(hasher.verify(CROSS_IMPL_HASH, "wrong")).resolves.toBe(false);
  });

  it("hashes with the pinned parameters and round-trips", async () => {
    const hasher = createPasswordHasher();
    const hash = await hasher.hash("s3cret-password");
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    await expect(hasher.verify(hash, "s3cret-password")).resolves.toBe(true);
    await expect(hasher.verify(hash, "s3cret-passwerd")).resolves.toBe(false);
  });

  it("propagates verification errors like the Cloudflare adapter", async () => {
    const hasher = createPasswordHasher();
    await expect(hasher.verify("not-an-argon2-hash", "demo2026")).rejects.toThrow(/Invalid hash/);
  });
});
