import type {
  ArbitrationResource,
  ExamResource,
  TasksResource,
} from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the qualification-exam resource bound to a transport request. */
export function createExamResource(request: RequestFn): ExamResource {
  return {
    start(projectId) {
      return request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/exam/start`,
      );
    },

    next(projectId) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/exam/next`,
      );
    },

    submit(assignmentId, body) {
      return request(
        "POST",
        `/exam/${encodeURIComponent(assignmentId)}/submit`,
        { body },
      );
    },
  };
}

/** Creates the rater task resource bound to a transport request. */
export function createTasksResource(request: RequestFn): TasksResource {
  return {
    next(projectId) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/tasks/next`,
      );
    },

    submit(assignmentId, body) {
      return request(
        "POST",
        `/tasks/${encodeURIComponent(assignmentId)}/submit`,
        { body },
      );
    },

    myAssignments(projectId, query) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/my/assignments`,
        { query },
      );
    },
  };
}

/** Creates the arbitrator resource bound to a transport request. */
export function createArbitrationResource(
  request: RequestFn,
): ArbitrationResource {
  return {
    next(projectId) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/arbitration/next`,
      );
    },

    submit(pairId, body) {
      return request(
        "POST",
        `/arbitration/${encodeURIComponent(pairId)}/submit`,
        { body },
      );
    },
  };
}
