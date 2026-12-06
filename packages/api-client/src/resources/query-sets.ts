import type { QuerySetsResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the query-set resource bound to a transport request. */
export function createQuerySetsResource(request: RequestFn): QuerySetsResource {
  return {
    list(projectId) {
      return request("GET", `/projects/${encodeURIComponent(projectId)}/query-sets`);
    },

    get(projectId, setId, query) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/query-sets/${encodeURIComponent(setId)}`,
        { query },
      );
    },

    create(projectId, body) {
      return request("POST", `/projects/${encodeURIComponent(projectId)}/query-sets`, {
        body,
      });
    },

    preview(projectId, body) {
      return request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/query-sets/preview`,
        { body },
      );
    },

    update(projectId, setId, body) {
      return request(
        "PATCH",
        `/projects/${encodeURIComponent(projectId)}/query-sets/${encodeURIComponent(setId)}`,
        { body },
      );
    },

    delete(projectId, setId) {
      return request(
        "DELETE",
        `/projects/${encodeURIComponent(projectId)}/query-sets/${encodeURIComponent(setId)}`,
      );
    },
  };
}
