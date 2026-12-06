import type { PerformanceResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the performance report resource bound to a transport request. */
export function createPerformanceResource(request: RequestFn): PerformanceResource {
  return {
    get(projectId, query) {
      return request("GET", `/projects/${encodeURIComponent(projectId)}/performance`, {
        query,
      });
    },
  };
}
