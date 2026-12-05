/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it } from "vitest";
import { productFingerprint, queryHash } from "@queryjudge/core/judging/fingerprint";

const FIELDS = ["title", "category", "image_url", "price"];

describe("queryHash", () => {
  it("returns 64 lowercase hex chars", () => {
    expect(queryHash("hello")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("matches known sha256 vectors", () => {
    // Locks the pure-JS implementation against standard sha256.
    expect(queryHash("hello")).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });

  it("normalizes trim + collapsed whitespace + lowercase", () => {
    // " 蓝牙  耳机 " -> trim + collapse whitespace runs to ONE space
    // -> "蓝牙 耳机"
    expect(queryHash(" 蓝牙  耳机 ")).toBe(queryHash("蓝牙 耳机"));
    expect(queryHash(" 蓝牙  耳机 ")).toBe(
      "b393a2b205c562e634867d9b14be60226544f2dc999da9bc7b85f9965dd78ccf",
    );
    // whitespace runs collapse to a single space, they are NOT removed
    expect(queryHash(" 蓝牙  耳机 ")).not.toBe(queryHash("蓝牙耳机"));
    expect(queryHash("  AbC   Def ")).toBe(queryHash("abc def"));
    expect(queryHash("abc def")).toBe(
      "010971ea0013a09d91df437de2cd6f66df4dbdf78974926175d8421055ad1f62",
    );
    // case-insensitive after lowercasing
    expect(queryHash("ABC")).toBe(queryHash("abc"));
  });

  it("differs for different normalized texts", () => {
    expect(queryHash("耳机")).not.toBe(queryHash("蓝牙"));
  });
});

describe("productFingerprint", () => {
  it("returns 64 lowercase hex chars", async () => {
    const fp = await productFingerprint(FIELDS, { title: "T" });
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is independent of product key order", async () => {
    const a = await productFingerprint(FIELDS, {
      title: "T",
      category: "C",
      image_url: "U",
      price: "1",
    });
    const b = await productFingerprint(FIELDS, {
      price: "1",
      image_url: "U",
      category: "C",
      title: "T",
    });
    expect(a).toBe(b);
  });

  it("treats a missing field as an empty string", async () => {
    const full = await productFingerprint(FIELDS, {
      title: "T",
      category: "",
      image_url: "",
      price: "",
    });
    const partial = await productFingerprint(FIELDS, { title: "T" });
    expect(partial).toBe(full);
  });

  it("changes when any field value changes", async () => {
    const a = await productFingerprint(FIELDS, { title: "T", price: "1" });
    const b = await productFingerprint(FIELDS, { title: "T2", price: "1" });
    expect(a).not.toBe(b);
  });
});
