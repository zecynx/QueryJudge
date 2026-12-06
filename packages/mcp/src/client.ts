/**
 * Stable import site for the MCP package's HTTP layer.
 *
 * Transport, error mapping, and every REST resource method now live in
 * @queryjudge/api-client; this module re-exports the pieces the tools and
 * result mapper depend on so their imports stay unchanged.
 */
export { ApiError, createClient } from "@queryjudge/api-client";
export type { QueryJudgeClient as ApiClient } from "@queryjudge/api-client";
