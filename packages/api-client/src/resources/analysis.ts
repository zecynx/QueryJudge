import type { AuditResource, JudgmentsResource, QcResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the judgment drill-down resource bound to a transport request. */
export function createJudgmentsResource(request: RequestFn): JudgmentsResource {
  return {
    list(projectId, query) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/judgments`,
        { query },
      );
    },

    byRoundQuery(roundId, queryId) {
      return request(
        "GET",
        `/rounds/${encodeURIComponent(roundId)}/queries/${encodeURIComponent(queryId)}/judgments`,
      );
    },
  };
}

/** Creates the round quality-control resource bound to a transport request. */
export function createQcResource(request: RequestFn): QcResource {
  return {
    get(roundId) {
      return request("GET", `/rounds/${encodeURIComponent(roundId)}/qc`);
    },
  };
}

/** Creates the project audit-trail resource bound to a transport request. */
export function createAuditResource(request: RequestFn): AuditResource {
  return {
    list(projectId, query) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/audit-logs`,
        { query },
      );
    },
  };
}
