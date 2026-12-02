// Shared "persist fetched results for one query" path (M6 Task 5).
//
// Extracted from rounds.ts import-results so the search-fetch queue consumer
// and the file-import endpoint write snapshots/pairs with IDENTICAL
// semantics:
//   - snapshots are unique per (round, product_id) — an existing snapshot
//     for the same product in this round is reused, never re-inserted;
//   - pairs are unique per (round, query, product_id) — a duplicate within
//     the fetched items keeps the first occurrence (and its rank);
//   - pairs carry the round's human_votes_required (M7: 1 for human_llm
//     rounds, 2 otherwise — the caller derives it from config.judging);
//   - snapshots carry a fingerprint computed from the project's configured
//     fingerprintFields;
//   - inserts are chunked below the D1 bound-variable cap (100).
//
// Behavior notes: no detectReuse here — import-results runs it once per
// import, the consumer runs it once per round when the last fetch job
// resolves.

import { eq } from "drizzle-orm";
import type { FetchedProduct } from "../connector/rest";
import type { createDb } from "../db/client";
import { pairs, productSnapshots } from "../db/schema";
import { productFingerprint } from "./fingerprint";

type Db = ReturnType<typeof createDb>;

interface RoundRef {
  id: string;
  projectId: string;
}

interface QueryRef {
  id: string;
}

/** FetchedProduct widened so the file-import path can hand over attrs
 *  verbatim: import-results stores the attrs cell text as-is (it may be
 *  arbitrary non-JSON text from a CSV), while the fetch consumer always
 *  passes a parsed object (or null). Strings are stored untouched; objects
 *  are JSON.stringify'd. */
export type PersistItem = Omit<FetchedProduct, "attrs"> & {
  attrs: Record<string, unknown> | string | null;
};

/** Field source for a product's snapshot, captured independently of the
 *  per-query item groups. import-results groups rows by query but must keep
 *  the M2 single-pass semantics where a product's snapshot fields come from
 *  its first occurrence in FILE order — which may sit in a later-processed
 *  query group. The import endpoint records the first accepted row per
 *  product_id and passes the map here; the fetch consumer (one query at a
 *  time, items already in fetch order) does not need it. */
export interface SnapshotSeed {
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: Record<string, unknown> | string | null;
}

// 9 rows per chunk keeps both inserts under D1's 100-bound-variable cap:
// drizzle inlines column defaults, so snapshot inserts emit 11 columns
// (10 provided + captured_at) and pair inserts 10 (8 provided + reuse_flag,
// skip_reuse_detection) — 9 × 11 = 99 at most.
const INSERT_CHUNK_SIZE = 9;

/**
 * Persists the connector's fetched products for a single (round, query) as
 * product snapshots + pending pairs. Returns how many pairs were created
 * (0 is legitimate: a query may fetch zero usable products).
 * humanVotesRequired is the round judging mode's human-vote count (M7:
 * 0 for llm_panel/llm_cascade, 1 for human_llm, 2 for human) stamped on every
 * new pair.
 */
export async function persistQueryResults(
  db: Db,
  round: RoundRef,
  query: QueryRef,
  items: PersistItem[],
  fingerprintFields: string[],
  humanVotesRequired: number,
  snapshotSeeds?: ReadonlyMap<string, SnapshotSeed>,
): Promise<{ pairsCreated: number }> {
  const existingSnapshots = await db
    .select({ id: productSnapshots.id, productId: productSnapshots.productId })
    .from(productSnapshots)
    .where(eq(productSnapshots.roundId, round.id));
  const snapshotByProduct = new Map(
    existingSnapshots.map((s) => [s.productId, s.id]),
  );
  const existingPairs = await db
    .select({ queryId: pairs.queryId, productId: pairs.productId })
    .from(pairs)
    .where(eq(pairs.roundId, round.id));
  const seenPairs = new Set(
    existingPairs.map((p) => `${p.queryId}|${p.productId}`),
  );

  interface AcceptedItem {
    productId: string;
    rank: number;
    snapshotId: string;
  }
  const accepted: AcceptedItem[] = [];
  interface NewSnapshot {
    id: string;
    productId: string;
    title: string;
    category: string | null;
    imageUrl: string | null;
    price: string | null;
    attrs: string | null;
  }
  const newSnapshots = new Map<string, NewSnapshot>();

  for (const item of items) {
    const productId = item.product_id;
    if (productId === "") continue; // no usable key — cannot satisfy constraints
    const pairKey = `${query.id}|${productId}`;
    if (seenPairs.has(pairKey)) continue; // first occurrence wins
    seenPairs.add(pairKey);

    let snapshotId = snapshotByProduct.get(productId);
    if (!snapshotId) {
      snapshotId = crypto.randomUUID();
      snapshotByProduct.set(productId, snapshotId);
      // A caller-supplied seed (import-results' file-order first occurrence)
      // wins over this group-local item's fields so snapshot creation is
      // row-order equivalent to the pre-grouping single-pass scan.
      const seed = snapshotSeeds?.get(productId);
      const attrsSource = seed === undefined ? item.attrs : seed.attrs;
      newSnapshots.set(productId, {
        id: snapshotId,
        productId,
        // A fetched product without a title cannot satisfy
        // product_snapshots.title NOT NULL — keep the insert safe.
        title: seed?.title ?? item.title ?? "",
        category: seed === undefined ? item.category : seed.category,
        imageUrl: seed === undefined ? item.image_url : seed.image_url,
        price: seed === undefined ? item.price : seed.price,
        attrs:
          attrsSource === null
            ? null
            : typeof attrsSource === "string"
              ? attrsSource
              : JSON.stringify(attrsSource),
      });
    }
    accepted.push({ productId, rank: item.rank, snapshotId });
  }

  if (accepted.length === 0) return { pairsCreated: 0 };

  // One fingerprint per NEW product (existing snapshots are untouched).
  const fingerprints = new Map(
    await Promise.all(
      [...newSnapshots].map(
        async ([productId, snap]) =>
          [
            productId,
            await productFingerprint(fingerprintFields, {
              title: snap.title,
              category: snap.category ?? "",
              image_url: snap.imageUrl ?? "",
              price: snap.price ?? "",
              attrs: snap.attrs,
              product_id: productId,
            }),
          ] as const,
      ),
    ),
  );

  const snapshotRows = [...newSnapshots.values()].map((snap) => ({
    id: snap.id,
    projectId: round.projectId,
    productId: snap.productId,
    title: snap.title,
    category: snap.category === "" ? null : snap.category,
    imageUrl: snap.imageUrl === "" ? null : snap.imageUrl,
    price: snap.price === "" ? null : snap.price,
    attrs: snap.attrs,
    fingerprint: fingerprints.get(snap.productId)!,
    roundId: round.id,
  }));
  for (let i = 0; i < snapshotRows.length; i += INSERT_CHUNK_SIZE) {
    await db
      .insert(productSnapshots)
      .values(snapshotRows.slice(i, i + INSERT_CHUNK_SIZE));
  }

  const pairRows = accepted.map((a) => ({
    id: crypto.randomUUID(),
    roundId: round.id,
    queryId: query.id,
    productId: a.productId,
    snapshotId: a.snapshotId,
    rank: a.rank,
    status: "pending" as const,
    humanVotesRequired,
  }));
  for (let i = 0; i < pairRows.length; i += INSERT_CHUNK_SIZE) {
    await db.insert(pairs).values(pairRows.slice(i, i + INSERT_CHUNK_SIZE));
  }

  return { pairsCreated: accepted.length };
}
