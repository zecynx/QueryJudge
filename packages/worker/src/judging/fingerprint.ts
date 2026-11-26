/**
 * Fingerprint / hash utilities for the judging domain.
 *
 * - `productFingerprint` is async (uses WebCrypto `crypto.subtle`, native in
 *   Workers) and key-order independent: it serializes only the configured
 *   fields in their given order, treating missing values as "".
 * - `queryHash` is synchronous (pure-JS sha256, no deps, output compatible
 *   with WebCrypto/SubtleCrypto) over normalized text:
 *   trim + collapse runs of whitespace to a single space + lowercase.
 */

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

/** Pure-JS sha256 over a UTF-8 string, returned as 64 lowercase hex chars. */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);

  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ];

  const bitLenHi = Math.floor(bytes.length / 0x20000000);
  const bitLenLo = (bytes.length << 3) >>> 0;

  // Padded message length: multiple of 64, with 8-byte length trailer.
  const withLen = (((bytes.length + 8) >>> 6) << 6) + 64;
  const msg = new Uint8Array(withLen);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(withLen - 8, bitLenHi);
  dv.setUint32(withLen - 4, bitLenLo);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let block = 0; block < withLen; block += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = dv.getUint32(block + t * 4);
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  let out = "";
  for (const word of h) {
    out += word.toString(16).padStart(8, "0");
  }
  return out;
}

function normalizeQueryText(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * sha256 hex of the normalized query text. Synchronous (pure JS, no deps),
 * output matches `crypto.subtle.digest("SHA-256", ...)`.
 */
export function queryHash(text: string): string {
  return sha256Hex(normalizeQueryText(text));
}

function canonicalize(fields: string[], product: Record<string, unknown>): string {
  return fields
    .map((field) => `${field}=${product[field] == null ? "" : String(product[field])}`)
    .join("\n");
}

/**
 * sha256 hex fingerprint of a product over the configured fields, in field
 * order (therefore key-order independent). Missing values participate as "".
 */
export async function productFingerprint(
  fields: string[],
  product: Record<string, unknown>,
): Promise<string> {
  const data = new TextEncoder().encode(canonicalize(fields, product));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
