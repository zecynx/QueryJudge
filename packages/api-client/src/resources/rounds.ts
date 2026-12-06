import type {
  MetricsOptions,
  RequestOptions,
  Round,
  RoundMetrics,
  RoundProgress,
  RoundsResource,
} from "../types.js";
import { createRoundOpsResource } from "./round-ops.js";

/** Transport shape the resource modules receive from {@link createClient}. */
export type RequestFn = <T = unknown>(
  method: string,
  path: string,
  opts?: RequestOptions,
) => Promise<T>;

/** Creates the rounds and metrics resource bound to a transport request. */
export function createRoundsResource(request: RequestFn): RoundsResource {
  return {
    list(projectId, query) {
      return request("GET", `/projects/${encodeURIComponent(projectId)}/rounds`, { query });
    },

    get(roundId) {
      return request<Round>("GET", `/rounds/${encodeURIComponent(roundId)}`);
    },

    create(projectId, body) {
      return request<{ round: Round }>(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/rounds`,
        { body },
      );
    },

    start(roundId) {
      return request<{ round: Round }>(
        "POST",
        `/rounds/${encodeURIComponent(roundId)}/start`,
      );
    },

    progress(roundId) {
      return request<RoundProgress>(
        "GET",
        `/rounds/${encodeURIComponent(roundId)}/progress`,
      );
    },

    metrics(roundId, opts?: MetricsOptions) {
      return request<RoundMetrics>(
        "GET",
        `/rounds/${encodeURIComponent(roundId)}/metrics`,
        {
          query: {
            k: opts?.k === undefined ? undefined : opts.k.join(","),
            gain: opts?.gain,
            weight: opts?.weight,
            relevance_threshold: opts?.relevanceThreshold,
            per_query: opts?.perQuery ? 1 : undefined,
          },
        },
      );
    },

    compare(a, b, opts) {
      return request(
        "GET",
        `/rounds/${encodeURIComponent(a)}/compare/${encodeURIComponent(b)}`,
        { query: { k: opts?.k } },
      );
    },

    ...createRoundOpsResource(request),
  };
}
