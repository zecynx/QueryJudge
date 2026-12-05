import {
  handleFetchBatch,
  handleLlmBatch,
  type Database,
  type FetchBatch,
  type FetchMessageBody,
  type LlmBatch,
  type LlmMessageBody,
  type Services,
} from "@queryjudge/core";
import { createPasswordHasher } from "../adapters/passwords";
import {
  createInProcessQueue,
  recoverPendingJobs,
  type InProcessQueue,
} from "../adapters/queue";
import { createSessionStore, ensureSessionSchema } from "../adapters/sessions";
import type { ServerConfig } from "../config";
import type { SqliteHandle } from "../db/sqlite";

export interface ServerRuntime {
  services: Services;
  queues: {
    searchFetch: InProcessQueue<FetchMessageBody>;
    llmAnnotate: InProcessQueue<LlmMessageBody>;
  };
  recovery: () => Promise<void>;
}

export function buildRuntime(
  config: ServerConfig,
  db: Database,
  raw: SqliteHandle,
): ServerRuntime {
  ensureSessionSchema(raw);
  const sessions = createSessionStore(raw);
  const passwords = createPasswordHasher();

  // The queues are declared before `services` exists so their consumers can
  // resolve the same object lazily on every delivery.
  let services: Services;

  const searchFetch = createInProcessQueue<FetchMessageBody>({
    consumer: (s, batch) => handleFetchBatch(s, batch as FetchBatch),
    getServices: () => services,
    concurrency: config.scoringConcurrency,
  });

  const llmAnnotate = createInProcessQueue<LlmMessageBody>({
    consumer: (s, batch) => handleLlmBatch(s, batch as LlmBatch),
    getServices: () => services,
    concurrency: config.scoringConcurrency,
  });

  const queues = { searchFetch, llmAnnotate };

  services = {
    db,
    sessions,
    passwords,
    config: {
      masterKey: config.masterKey,
      credentialKey: config.credentialKey,
      demoMode: config.demoMode,
      demoResetToken: config.demoResetToken,
    },
    queues,
    workersAi: undefined,
  };

  return {
    services,
    queues,
    recovery: async () => {
      await recoverPendingJobs(services, queues, { staleMinutes: 0 });
    },
  };
}
