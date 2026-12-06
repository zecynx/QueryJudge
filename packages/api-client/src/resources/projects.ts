import type { ProjectsResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the project lookup resource bound to a transport request. */
export function createProjectsResource(request: RequestFn): ProjectsResource {
  return {
    list(query) {
      return request("GET", "/projects", { query });
    },

    get(projectId) {
      return request("GET", `/projects/${encodeURIComponent(projectId)}`);
    },
  };
}
