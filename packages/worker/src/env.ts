export interface Env {
  DB: D1Database;
  SESSIONS: KVNamespace;
  ASSETS: Fetcher;
  MASTER_KEY: string; // wrangler secret
  // M6 wrangler secret: 32-byte hex (64 chars) or base64 (44 chars) master
  // key for search-source credential encryption. Absent → credential writes
  // fail closed with 503 encryption_not_configured.
  CREDENTIAL_KEY?: string;
}
