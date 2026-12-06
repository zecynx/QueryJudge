import type { LlmCalibrationsResource, RoundsResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Round lifecycle operations that are not part of the CLI's core surface. */
export type RoundOpsResource = Pick<
  RoundsResource,
  | "importResults"
  | "retryFetch"
  | "retryAnnotate"
  | "fallbackToHuman"
  | "invalidations"
  | "resolveInvalidations"
  | "resample"
>;

/** Creates the round-operation resource bound to a transport request. */
export function createRoundOpsResource(request: RequestFn): RoundOpsResource {
  return {
    importResults(roundId, body) {
      return request(
        "POST",
        `/rounds/${encodeURIComponent(roundId)}/import-results`,
        { body },
      );
    },

    retryFetch(roundId) {
      return request(
        "POST",
        `/rounds/${encodeURIComponent(roundId)}/fetch/retry`,
      );
    },

    retryAnnotate(roundId) {
      return request(
        "POST",
        `/rounds/${encodeURIComponent(roundId)}/annotate/retry`,
      );
    },

    fallbackToHuman(roundId) {
      return request(
        "POST",
        `/rounds/${encodeURIComponent(roundId)}/annotate/fallback`,
      );
    },

    invalidations(roundId) {
      return request(
        "GET",
        `/rounds/${encodeURIComponent(roundId)}/invalidations`,
      );
    },

    resolveInvalidations(roundId, body) {
      return request(
        "POST",
        `/rounds/${encodeURIComponent(roundId)}/invalidations/resolve`,
        { body },
      );
    },

    resample(roundId) {
      return request(
        "POST",
        `/rounds/${encodeURIComponent(roundId)}/resample`,
      );
    },
  };
}

/** Creates the LLM calibration run resource bound to a transport request. */
export function createLlmCalibrationsResource(
  request: RequestFn,
): LlmCalibrationsResource {
  return {
    run(projectId, configId) {
      return request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/llm-configs/${encodeURIComponent(configId)}/calibrations`,
      );
    },

    list(projectId) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/llm-calibrations`,
      );
    },

    get(projectId, runId) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/llm-calibrations/${encodeURIComponent(runId)}`,
      );
    },

    retry(projectId, runId) {
      return request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/llm-calibrations/${encodeURIComponent(runId)}/retry`,
      );
    },
  };
}
