import { describe, expect, it } from "vitest";
import {
  DEMO_PRODUCTS, DEMO_QUERIES, DEMO_ROUND_PLANS, DEMO_SLICE_CATEGORY,
  type DemoRoundKey,
} from "../src/demo/fixtures";

const ROUNDS: DemoRoundKey[] = ["r1", "r2", "r3", "r4", "r5", "r6"];
const keysFor = (round: DemoRoundKey): Set<string> => {
  const plan = DEMO_ROUND_PLANS[round];
  return new Set(Object.entries(plan.rankings).flatMap(([q, items]) =>
    items.map((i) => `${q}|${i.productId}`)));
};
const reusableKeysFor = (round: DemoRoundKey): Set<string> => {
  const plan = DEMO_ROUND_PLANS[round];
  return new Set(Object.entries(plan.rankings).flatMap(([q, items]) =>
    items.filter((i) => i.snapshot === undefined)
      .map((i) => `${q}|${i.productId}`)));
};

describe("demo fixtures", () => {
  it("defines the ten headphone queries from the spec", () => {
    expect(DEMO_QUERIES.map((q) => [q.id, q.text, q.category, q.queryType, q.frequency])).toEqual([
      ["demo-q-1", "无线降噪耳机", "头戴耳机", "product_seek", 5200],
      ["demo-q-2", "入耳式降噪耳机", "真无线耳机", "product_seek", 4800],
      ["demo-q-3", "适合小耳道的无线耳机", "真无线耳机", "long_tail", 900],
      ["demo-q-4", "头戴式蓝牙耳机", "头戴耳机", "product_seek", 2600],
      ["demo-q-5", "运动防水蓝牙耳机", "真无线耳机", "product_seek", 2100],
      ["demo-q-6", "有线降噪耳机", "有线耳机", "product_seek", 1500],
      ["demo-q-7", "游戏耳机 低延迟", "游戏耳机", "product_seek", 1800],
      ["demo-q-8", "骨传导耳机 跑步", "骨传导耳机", "long_tail", 700],
      ["demo-q-9", "儿童耳机 护耳", "儿童耳机", "long_tail", 500],
      ["demo-q-10", "耳机替换耳罩", "耳机配件", "category_browse", 300],
    ]);
  });

  it("defines 80–100 unique products with valid categories and enough kids SKUs", () => {
    expect(DEMO_PRODUCTS.length).toBeGreaterThanOrEqual(80);
    expect(DEMO_PRODUCTS.length).toBeLessThanOrEqual(100);
    expect(new Set(DEMO_PRODUCTS.map((p) => p.productId)).size).toBe(DEMO_PRODUCTS.length);
    expect(DEMO_PRODUCTS.filter((p) => p.category === DEMO_SLICE_CATEGORY).length)
      .toBeGreaterThanOrEqual(20);
  });

  it("gives every round 10 queries × 10 ranks and only existing products", () => {
    const productIds = new Set(DEMO_PRODUCTS.map((p) => p.productId));
    for (const round of ROUNDS) {
      expect(Object.keys(DEMO_ROUND_PLANS[round].rankings).sort())
        .toEqual(DEMO_QUERIES.map((q) => q.id).sort());
      for (const q of DEMO_QUERIES) {
        const items = DEMO_ROUND_PLANS[round].rankings[q.id];
        expect(items).toHaveLength(10);
        for (const item of items) {
          expect(productIds.has(item.productId)).toBe(true);
          expect([0, 1, 2, 3]).toContain(item.grade);
        }
      }
    }
  });

  it("produces the target reuse counts", () => {
    const r1 = keysFor("r1");
    const r2 = keysFor("r2");
    const r3 = keysFor("r3");
    const r4 = keysFor("r4");
    const r5 = keysFor("r5");
    const r6 = keysFor("r6");
    const r6Reusable = reusableKeysFor("r6");
    const intersect = (a: Set<string>, b: Set<string>) => [...a].filter((k) => b.has(k)).length;
    expect(intersect(r2, r1)).toBe(70);
    expect(intersect(r3, new Set([...r1, ...r2]))).toBe(80);
    expect(intersect(r4, new Set([...r1, ...r2, ...r3]))).toBe(30);
    expect(intersect(r5, r4)).toBe(40);
    expect(r6.size).toBe(100);
    const overrides = DEMO_ROUND_PLANS.r6.rankings;
    expect(Object.values(overrides).flat().filter((i) => i.snapshot !== undefined)).toHaveLength(5);
    expect(intersect(r6Reusable, r5)).toBe(95);
  });

  it("keeps the 10 child-headphone pairs fresh and sliceable in R4/R5", () => {
    const r4Kids = DEMO_ROUND_PLANS.r4.rankings["demo-q-9"];
    const r5Kids = DEMO_ROUND_PLANS.r5.rankings["demo-q-9"];
    const productCategory = new Map(DEMO_PRODUCTS.map((p) => [p.productId, p.category]));
    expect(r4Kids.every((i) => productCategory.get(i.productId) === DEMO_SLICE_CATEGORY)).toBe(true);
    expect(r5Kids.every((i) => productCategory.get(i.productId) === DEMO_SLICE_CATEGORY)).toBe(true);
    const prior = new Set([
      ...DEMO_ROUND_PLANS.r1.rankings["demo-q-9"],
      ...DEMO_ROUND_PLANS.r2.rankings["demo-q-9"],
      ...DEMO_ROUND_PLANS.r3.rankings["demo-q-9"],
    ].map((i) => i.productId));
    expect(r4Kids.every((i) => !prior.has(i.productId))).toBe(true);
    const r4Ids = new Set(r4Kids.map((i) => i.productId));
    expect(r5Kids.every((i) => !r4Ids.has(i.productId))).toBe(true);
  });

  it("matches the Landing hero board grades for 无线降噪耳机 in R2", () => {
    const items = DEMO_ROUND_PLANS.r2.rankings["demo-q-1"];
    expect(items.slice(0, 4).map((i) => i.grade)).toEqual([3, 2, 1, 0]);
    const category = new Map(DEMO_PRODUCTS.map((p) => [p.productId, p.category]));
    expect(items.slice(0, 4).map((i) => category.get(i.productId))).toEqual([
      "头戴式耳机",
      "真无线耳机",
      "有线耳机",
      "耳机配件",
    ]);
  });
});
