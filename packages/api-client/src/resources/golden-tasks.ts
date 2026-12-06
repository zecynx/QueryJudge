import type { GoldenTasksResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the golden-task resource bound to a transport request. */
export function createGoldenTasksResource(
  request: RequestFn,
): GoldenTasksResource {
  return {
    list(projectId) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/golden-tasks`,
      );
    },

    create(projectId, body) {
      return request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/golden-tasks`,
        { body },
      );
    },

    update(projectId, taskId, body) {
      return request(
        "PATCH",
        `/projects/${encodeURIComponent(projectId)}/golden-tasks/${encodeURIComponent(taskId)}`,
        { body },
      );
    },
  };
}
