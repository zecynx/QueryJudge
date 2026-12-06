import type { QueriesResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the query-library resource bound to a transport request. */
export function createQueriesResource(request: RequestFn): QueriesResource {
  return {
    list(projectId, query) {
      return request("GET", `/projects/${encodeURIComponent(projectId)}/queries`, {
        query,
      });
    },

    import(projectId, body) {
      return request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/queries/import`,
        { body },
      );
    },
  };
}
