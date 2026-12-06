import type { LlmConfigsResource } from "../types.js";
import type { RequestFn } from "./rounds.js";

/** Creates the LLM judge configuration resource bound to a transport request. */
export function createLlmConfigsResource(
  request: RequestFn,
): LlmConfigsResource {
  return {
    list(projectId) {
      return request(
        "GET",
        `/projects/${encodeURIComponent(projectId)}/llm-configs`,
      );
    },

    test(projectId, configId, body) {
      return request(
        "POST",
        `/projects/${encodeURIComponent(projectId)}/llm-configs/${encodeURIComponent(configId)}/test`,
        { body },
      );
    },
  };
}
