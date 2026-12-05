import { createApp } from "../src/runtime/app";
import { createSession, type SessionData } from "../src/auth/session";
import type {
  JobQueue,
  PasswordHasher,
  Services,
  SessionStore,
  WorkersAiRunner,
} from "../src/runtime/services";
import type { FetchMessageBody } from "../src/judging/fetch-consumer";
import { handleFetchBatch } from "../src/judging/fetch-consumer";
import type { LlmMessageBody } from "../src/llm/annotate-consumer";
import { handleLlmBatch } from "../src/llm/annotate-consumer";
import {
  memberships,
  raterQualifications,
  users,
  type MembershipRole,
} from "../src/db/schema";
import type { Database } from "../src/db/database";
import { createDatabase } from "./support/db";
import { createTestD1, type TestD1Database } from "./support/d1";
import {
  applyD1Migrations,
  TEST_MIGRATIONS,
  type TestMigration,
} from "./support/migrations";

export type { DrizzleDb, Database } from "../src/db/database";
export { applyD1Migrations } from "./support/migrations";

export type Env = {
  DB: TestD1Database;
  SESSIONS: SessionStore;
  MASTER_KEY: string;
  CREDENTIAL_KEY?: string;
  SEARCH_FETCH?: JobQueue<FetchMessageBody>;
  LLM_ANNOTATE?: JobQueue<LlmMessageBody>;
  AI?: WorkersAiRunner;
  DEMO_MODE?: string;
  DEMO_RESET_TOKEN?: string;
  TEST_MIGRATIONS: TestMigration[];
};

/** In-memory KV stand-in for sessions. TTLs are intentionally ignored: the
 *  session tests that exercise expiry/renewal stay in the worker package. */
class MemorySessions implements SessionStore {
  readonly values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}

/** Records sends and, like a bound Worker queue, dispatches each batch to the
 *  core consumer asynchronously. Tests that need deterministic control pass
 *  their own queue instead of the default rather than mutating this one. */
class RecordingQueue<T> implements JobQueue<T> {
  readonly messages: T[] = [];
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly dispatch?: (messages: T[]) => Promise<void>,
  ) {}

  async send(body: T): Promise<void> {
    this.messages.push(body);
    this.enqueue([body]);
  }

  async sendBatch(messages: { body: T }[]): Promise<void> {
    const bodies = messages.map((message) => message.body);
    this.messages.push(...bodies);
    this.enqueue(bodies);
  }

  private enqueue(bodies: T[]): void {
    if (!this.dispatch || bodies.length === 0) return;
    // Cloudflare Queues batch deliveries on the order of a second. Preserve
    // that asynchrony so tests that interleave a human action with an
    // in-flight LLM/Fetch message keep their intended ordering.
    this.tail = this.tail
      .then(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 1_000);
          }),
      )
      .then(() => this.dispatch!(bodies))
      .catch((error) => {
        // A failing consumer is retried by the real queue; keep the test
        // process alive instead of surfacing an unhandled rejection.
        console.error("test queue dispatch failed", error);
      });
  }

  /** Awaits every batch currently scheduled, including batches appended while
   *  an earlier one was still running. */
  async drain(): Promise<void> {
    let current = this.tail;
    for (;;) {
      await current;
      if (current === this.tail) return;
      current = this.tail;
    }
  }
}

function dispatchFetch(bodies: FetchMessageBody[]): Promise<void> {
  return handleFetchBatch(servicesFor(env), {
    messages: bodies.map((body) => ({ body, ack() {}, retry() {} })),
  });
}

function dispatchLlm(bodies: LlmMessageBody[]): Promise<void> {
  return handleLlmBatch(servicesFor(env), {
    messages: bodies.map((body) => ({ body, ack() {}, retry() {} })),
  });
}

export const sessions = new MemorySessions();
const d1 = createTestD1();
const searchFetchQueue = new RecordingQueue<FetchMessageBody>(dispatchFetch);
const llmAnnotateQueue = new RecordingQueue<LlmMessageBody>(dispatchLlm);

export const env: Env = {
  DB: d1,
  SESSIONS: sessions,
  MASTER_KEY: "test-master-key",
  SEARCH_FETCH: searchFetchQueue,
  LLM_ANNOTATE: llmAnnotateQueue,
  TEST_MIGRATIONS,
};

/** Awaits queued work from both default queues. Fetch dispatches may enqueue
 *  LLM jobs, so the fetch queue drains first and the LLM queue second. */
export async function drainQueues(): Promise<void> {
  await searchFetchQueue.drain();
  await llmAnnotateQueue.drain();
}

export function createDb(envLike: Pick<Env, "DB"> = env): Database {
  return createDatabase(envLike.DB);
}

export const testPasswordHasher: PasswordHasher = {
  async hash(password: string): Promise<string> {
    return `test$${password}`;
  },
  async verify(hash: string, password: string): Promise<boolean> {
    return hash === `test$${password}`;
  },
};

export function servicesFor(envLike: Env): Services {
  return {
    db: createDb(envLike),
    sessions: envLike.SESSIONS,
    passwords: testPasswordHasher,
    config: {
      masterKey: envLike.MASTER_KEY,
      credentialKey: envLike.CREDENTIAL_KEY,
      demoMode: envLike.DEMO_MODE === "true",
      demoResetToken: envLike.DEMO_RESET_TOKEN,
    },
    queues: {
      searchFetch: envLike.SEARCH_FETCH,
      llmAnnotate: envLike.LLM_ANNOTATE,
    },
    workersAi: envLike.AI
      ? { run: (model, input) => envLike.AI!.run(model, input) }
      : undefined,
  };
}

export const app = createApp((bindings) => servicesFor(bindings as Env));

export const SELF = {
  async fetch(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    return app.request(input, init, env);
  },
};

/**
 * M4 test fixtures. The tasks/next dispatch gate requires a project
 * rater (or tenant admin/PM) membership plus a 'qualified'
 * rater_qualifications row; these helpers build both.
 */

/** Upserts a qualified rater_qualifications row for (projectId, userId),
 * clearing any previous suspension. */
export async function qualifyRater(
  db: Database,
  projectId: string,
  userId: string,
): Promise<void> {
  await db
    .insert(raterQualifications)
    .values({
      id: crypto.randomUUID(),
      projectId,
      userId,
      status: "qualified",
      examScore: 1,
      qualifiedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [raterQualifications.projectId, raterQualifications.userId],
      set: { status: "qualified", suspendedAt: null, suspendReason: null },
    });
}

/** Creates a user with a tenant-level membership (default role 'rater')
 * and a qualified qualification row for projectId, plus a session cookie. */
export async function makeQualifiedRater(
  db: Database,
  sessions: SessionStore,
  opts: {
    email: string;
    tenantId: string;
    projectId: string;
    role?: MembershipRole;
  },
): Promise<{ userId: string; cookie: string }> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    tenantId: opts.tenantId,
    email: opts.email,
    name: opts.email,
    passwordHash: "unused",
  });
  await db.insert(memberships).values({
    id: crypto.randomUUID(),
    userId,
    tenantId: opts.tenantId,
    role: opts.role ?? "rater",
  });
  await qualifyRater(db, opts.projectId, userId);
  const session: SessionData = { userId, tenantId: opts.tenantId };
  const token = await createSession(sessions, session);
  return { userId, cookie: `re_session=${token}` };
}
