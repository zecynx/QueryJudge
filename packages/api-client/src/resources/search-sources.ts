import type { SearchSourcesResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the search-source resource bound to a transport request. */
export function createSearchSourcesResource(
  request: RequestFn,
): SearchSourcesResource {
  return {
    list(projectId) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/search-sources`,
      );
    },

    test(projectId, sourceId, body) {
      return request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/search-sources/${encodeURIComponent(sourceId)}/test`,
        { body },
      );
    },

    templates(query) {
      return request("GET", "/search-source-templates", { query });
    },
  };
}
