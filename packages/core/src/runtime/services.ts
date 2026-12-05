import type { Database } from "../db/database";
import type { FetchMessageBody } from "../judging/fetch-consumer";
import type { LlmMessageBody } from "../llm/annotate-consumer";

export interface CoreConfig {
  masterKey: string;
  credentialKey?: string;
  demoMode: boolean;
  demoResetToken?: string;
  /** Emit `Secure` on the session cookie. Defaults to true; set to false only
   *  for plain-HTTP self-hosting on a trusted network. */
  secureCookies?: boolean;
}

/** KV-shaped interface; KVNamespace structurally satisfies it, so tests can
 *  pass env.SESSIONS directly. */
export interface SessionStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface JobQueue<T> {
  send(body: T, options?: { delaySeconds?: number }): Promise<void>;
  sendBatch(messages: { body: T }[]): Promise<void>;
}

export interface WorkersAiRunner {
  run(model: string, input: {
    messages: Array<{ role: string; content: string }>;
  }): Promise<unknown>;
}

export interface Services {
  db: Database; // dialect-neutral database port (unitOfWork/runSql/allSql)
  sessions: SessionStore;
  passwords: PasswordHasher;
  config: CoreConfig;
  queues: {
    searchFetch?: JobQueue<FetchMessageBody>;
    llmAnnotate?: JobQueue<LlmMessageBody>;
  };
  workersAi?: WorkersAiRunner;
}
