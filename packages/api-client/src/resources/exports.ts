import type { ExportsResource, RequestOptions } from "../types.js";

/**
 * Exports stream large bodies, so the default 10s timeout would abort them
 * mid-download (R12).
 */
export const EXPORT_TIMEOUT_MS = 300_000;

/** Transport shape for byte-returning requests. */
export type RequestBytesFn = (
  method: string,
  path: string,
  opts?: RequestOptions,
) => Promise<Uint8Array>;

/** Creates the binary export resource bound to a transport request. */
export function createExportsResource(requestBytes: RequestBytesFn): ExportsResource {
  return {
    labelsCsv(projectId) {
      return requestBytes(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/labels.csv`,
        { timeoutMs: EXPORT_TIMEOUT_MS },
      );
    },

    performanceCsv(projectId, query) {
      return requestBytes(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/performance.csv`,
        { query, timeoutMs: EXPORT_TIMEOUT_MS },
      );
    },

    projectArchive(projectId) {
      return requestBytes(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/export`,
        { timeoutMs: EXPORT_TIMEOUT_MS },
      );
    },
  };
}
