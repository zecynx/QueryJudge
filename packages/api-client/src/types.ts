/** Query-string value accepted by the low-level transport methods. */
export type QueryValue = string | number | boolean | undefined;

/** Configuration for {@link createClient}. */
export interface ClientOptions {
  /** Origin of the QueryJudge deployment, for example `https://queryjudge.example.com`. */
  baseUrl: string;
  /** Bearer token used for every request. */
  token: string;
  /** Request timeout in milliseconds. Defaults to 10_000. */
  timeoutMs?: number;
  /** Path prefix mounted by the server. Defaults to `/v1`. */
  apiPrefix?: string;
  /** Fetch implementation override, primarily for tests. */
  fetch?: typeof fetch;
}

/** Options shared by every low-level request method. */
export interface RequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** Overrides the client timeout for this call (ms). */
  timeoutMs?: number;
}

/** Lifecycle state of an evaluation round. */
export type RoundStatus = "collecting" | "draft" | "rating" | "arbitrating" | "done";

/** An evaluation round as returned by `GET /rounds/:id`. */
export interface Round {
  id: string;
  projectId: string;
  name: string;
  status: RoundStatus;
  createdAt: string;
  pairCounts: Record<string, number>;
  judging?: { mode: string; llm_config_ids: string[]; routing?: unknown };
  query_set?: { id: string; name: string } | null;
}

/** Live progress counters for a round. */
export interface RoundProgress {
  status: RoundStatus;
  project_id: string;
  total: number;
  pending: number;
  rating: number;
  arbitration: number;
  invalidated: number;
  finalized: number;
  percent: number;
  reuse: { reused: number; fresh_judged: number; invalidated_pending: number };
  fetch: { total: number; pending: number; success: number; failed: number } | null;
  llm?: { total: number; pending: number; success: number; failed: number } | null;
}

/** One query's NDCG breakdown in a metrics report. */
export interface PerQueryMetric {
  query_id: string;
  query_text: string;
  ndcg: Record<string, number>;
}

/** Metrics report returned by `GET /rounds/:id/metrics`. */
export interface RoundMetrics {
  round_id: string;
  status: RoundStatus;
  graded_pairs: number;
  total_pairs: number;
  ks: number[];
  gain: string;
  weight: string;
  relevance_threshold: number;
  overall: {
    ndcg: Record<string, number | null>;
    precision: Record<string, number | null>;
    mrr: Record<string, number | null>;
  };
  by_category: Record<string, { queries: number; ndcg: Record<string, number | null> }>;
  by_query_type: Record<string, { queries: number; ndcg: Record<string, number | null> }>;
  coverage: Record<string, number>;
  per_query?: PerQueryMetric[];
}

/** Body accepted by `POST /projects/:id/rounds`. */
export interface CreateRoundBody {
  name: string;
  search_source_id?: string;
  query_set_id?: string;
  top_n?: number;
  judging?: unknown;
}

/** Query options for a round metrics report. */
export interface MetricsOptions {
  k?: number[];
  gain?: "exp" | "linear";
  weight?: "frequency" | "none";
  relevanceThreshold?: number;
  perQuery?: boolean;
}

/** Round and metrics endpoints used by the CLI and MCP. */
export interface RoundsResource {
  list(projectId: string, query?: { page?: number; page_size?: number }): Promise<unknown>;
  get(roundId: string): Promise<Round>;
  create(projectId: string, body: CreateRoundBody): Promise<{ round: Round }>;
  start(roundId: string): Promise<{ round: Round }>;
  progress(roundId: string): Promise<RoundProgress>;
  metrics(roundId: string, opts?: MetricsOptions): Promise<RoundMetrics>;
  compare(a: string, b: string, opts?: { k?: number }): Promise<unknown>;
  importResults(roundId: string, body: Record<string, unknown>): Promise<unknown>;
  retryFetch(roundId: string): Promise<unknown>;
  retryAnnotate(roundId: string): Promise<unknown>;
  fallbackToHuman(roundId: string): Promise<unknown>;
  invalidations(roundId: string): Promise<unknown>;
  resolveInvalidations(roundId: string, body: Record<string, unknown>): Promise<unknown>;
  resample(roundId: string): Promise<unknown>;
}

/** LLM calibration run endpoints. */
export interface LlmCalibrationsResource {
  run(projectId: string, configId: string): Promise<unknown>;
  list(projectId: string): Promise<unknown>;
  get(projectId: string, runId: string): Promise<unknown>;
  retry(projectId: string, runId: string): Promise<unknown>;
}

/** Project judgment drill-down endpoints. */
export interface JudgmentsResource {
  list(projectId: string, query?: Record<string, QueryValue>): Promise<unknown>;
  byRoundQuery(roundId: string, queryId: string): Promise<unknown>;
}

/** Round quality-control report endpoint. */
export interface QcResource {
  get(roundId: string): Promise<unknown>;
}

/** Project audit-trail endpoint. */
export interface AuditResource {
  list(projectId: string, query?: Record<string, QueryValue>): Promise<unknown>;
}

/** Rater qualification-exam endpoints. */
export interface ExamResource {
  start(projectId: string): Promise<unknown>;
  next(projectId: string): Promise<unknown>;
  submit(assignmentId: string, body: Record<string, unknown>): Promise<unknown>;
}

/** Rater task endpoints. */
export interface TasksResource {
  next(projectId: string): Promise<unknown>;
  submit(assignmentId: string, body: Record<string, unknown>): Promise<unknown>;
  myAssignments(projectId: string, query?: Record<string, QueryValue>): Promise<unknown>;
}

/** Arbitrator endpoints. */
export interface ArbitrationResource {
  next(projectId: string): Promise<unknown>;
  submit(pairId: string, body: Record<string, unknown>): Promise<unknown>;
}

/** Performance report endpoint used by the CLI. */
export interface PerformanceResource {
  get(
    projectId: string,
    query?: { from?: string; to?: string; round_id?: string },
  ): Promise<unknown>;
}

/** Binary export endpoints used by the CLI. */
export interface ExportsResource {
  labelsCsv(projectId: string): Promise<Uint8Array>;
  performanceCsv(
    projectId: string,
    query?: { from?: string; to?: string; round_id?: string },
  ): Promise<Uint8Array>;
  projectArchive(projectId: string): Promise<Uint8Array>;
}

/** Project endpoints. */
export interface ProjectsResource {
  list(query?: Record<string, QueryValue>): Promise<unknown>;
  get(projectId: string): Promise<unknown>;
}

/** Query-library endpoints. */
export interface QueriesResource {
  list(
    projectId: string,
    query?: Record<string, QueryValue>,
  ): Promise<unknown>;
  import(projectId: string, body: Record<string, unknown>): Promise<unknown>;
}

/** Query-set (sampling draw) endpoints. */
export interface QuerySetsResource {
  list(projectId: string): Promise<unknown>;
  get(
    projectId: string,
    setId: string,
    query?: Record<string, QueryValue>,
  ): Promise<unknown>;
  create(projectId: string, body: Record<string, unknown>): Promise<unknown>;
  preview(projectId: string, body: Record<string, unknown>): Promise<unknown>;
  update(
    projectId: string,
    setId: string,
    body: Record<string, unknown>,
  ): Promise<unknown>;
  delete(projectId: string, setId: string): Promise<unknown>;
}

/** Golden-task bank endpoints. */
export interface GoldenTasksResource {
  list(projectId: string): Promise<unknown>;
  create(projectId: string, body: Record<string, unknown>): Promise<unknown>;
  update(
    projectId: string,
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<unknown>;
}

/** Search-source endpoints. */
export interface SearchSourcesResource {
  list(projectId: string): Promise<unknown>;
  test(
    projectId: string,
    sourceId: string,
    body: Record<string, unknown>,
  ): Promise<unknown>;
  templates(query?: Record<string, QueryValue>): Promise<unknown>;
}

/** LLM judge configuration endpoints. */
export interface LlmConfigsResource {
  list(projectId: string): Promise<unknown>;
  test(
    projectId: string,
    configId: string,
    body: Record<string, unknown>,
  ): Promise<unknown>;
}

/** The typed HTTP client returned by {@link createClient}. */
export interface QueryJudgeClient {
  /**
   * Low-level escape hatch; not covered by the compatibility promise.
   * Application code should prefer the resource methods once available.
   */
  request<T = unknown>(method: string, path: string, opts?: RequestOptions): Promise<T>;
  /**
   * Low-level escape hatch; not covered by the compatibility promise.
   * Application code should prefer the resource methods once available.
   */
  requestText(method: string, path: string, opts?: RequestOptions): Promise<string>;
  /**
   * Low-level escape hatch; not covered by the compatibility promise.
   * Application code should prefer the resource methods once available.
   */
  requestBytes(method: string, path: string, opts?: RequestOptions): Promise<Uint8Array>;
  /** Evaluation round and metrics endpoints. */
  rounds: RoundsResource;
  /** LLM calibration run endpoints. */
  llmCalibrations: LlmCalibrationsResource;
  /** Project judgment drill-down endpoints. */
  judgments: JudgmentsResource;
  /** Round quality-control report endpoint. */
  qc: QcResource;
  /** Project audit-trail endpoint. */
  audit: AuditResource;
  /** Rater qualification-exam endpoints. */
  exam: ExamResource;
  /** Rater task endpoints. */
  tasks: TasksResource;
  /** Arbitrator endpoints. */
  arbitration: ArbitrationResource;
  /** Real-time performance report endpoint. */
  performance: PerformanceResource;
  /** Streamed binary exports (CSV, project archive). */
  exports: ExportsResource;
  /** Project lookup endpoints. */
  projects: ProjectsResource;
  /** Query-library endpoints. */
  queries: QueriesResource;
  /** Query-set (sampling draw) endpoints. */
  querySets: QuerySetsResource;
  /** Golden-task bank endpoints. */
  goldenTasks: GoldenTasksResource;
  /** Search-source endpoints. */
  searchSources: SearchSourcesResource;
  /** LLM judge configuration endpoints. */
  llmConfigs: LlmConfigsResource;
}
