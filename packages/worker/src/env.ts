export interface Env {
  DB: D1Database;
  SESSIONS: KVNamespace;
  ASSETS: Fetcher;
  MASTER_KEY: string; // wrangler secret
}
