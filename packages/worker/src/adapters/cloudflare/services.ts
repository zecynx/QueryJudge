import { createDb } from "../../db/client";
import type { Env } from "../../env";
import type { FetchMessageBody } from "../../judging/fetch-consumer";
import type { LlmMessageBody } from "../../llm/annotate-consumer";
import type { JobQueue, Services } from "../../runtime/services";
import { argon2PasswordHasher } from "./passwords";

/** Workers Queue bindings satisfy JobQueue at runtime; the only structural
 *  mismatch is that send/sendBatch resolve to metadata responses instead of
 *  void. Bridge the return type at the adapter boundary while keeping the
 *  binding itself (identity included — callers only await). */
function asJobQueue<T>(queue: Queue<T> | undefined): JobQueue<T> | undefined {
  return queue as unknown as JobQueue<T> | undefined;
}

export function buildServices(env: Env): Services {
  return {
    db: createDb(env),
    sessions: env.SESSIONS,
    passwords: argon2PasswordHasher,
    config: {
      masterKey: env.MASTER_KEY,
      credentialKey: env.CREDENTIAL_KEY,
      demoMode: env.DEMO_MODE === "true",
      demoResetToken: env.DEMO_RESET_TOKEN,
    },
    queues: {
      searchFetch: asJobQueue<FetchMessageBody>(env.SEARCH_FETCH),
      llmAnnotate: asJobQueue<LlmMessageBody>(env.LLM_ANNOTATE),
    },
    workersAi: env.AI
      ? { run: (model, input) => env.AI!.run(model as never, input as never) }
      : undefined,
  };
}
