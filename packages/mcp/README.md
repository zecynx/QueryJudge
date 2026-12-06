# @queryjudge/mcp

A [Model Context Protocol](https://modelcontextprotocol.io) stdio server for [QueryJudge](https://github.com/zecynx/queryjudge), the open-source search-relevance evaluation platform.

It exposes the QueryJudge REST API as **51 tools in three groups**, so an agent can operate evaluations (projects, query sets, rounds, search sources, LLM judges), take part in evaluation work (rater exams, tasks, blind arbitration), and analyze results (metrics, comparisons, QC, performance, audit logs).

- Node.js **>= 20**. MIT licensed.
- Pure HTTP client built on `@queryjudge/api-client`: no database access, no business logic re-implemented, no data persisted. The token is read from the environment at startup.
- One tool per API endpoint. Role checks, tenant isolation, admission exams, golden-task mixing, and circuit breakers all remain enforced by the Worker; this package only forwards the 401/403 and other error codes.
- Tool results larger than 256 KB are truncated at a UTF-8 boundary and marked `truncated: true`.

## Quick start

1. In QueryJudge, open **Settings → API tokens** (`/settings/tokens`) and create a token. The plaintext (`qj_` + 64 hex characters) is shown **once**; copy it now.
2. Add the server to your MCP client with the two required environment variables (see below).
3. Ask your agent something like: *"List my projects, then pull the NDCG@10 and QC report for the latest round."*

For least privilege, create a dedicated account with only the role the agent needs (rater, arbitrator, or project manager) and issue the token from that account. Do not hand a `tenant_admin` token to an agent that only judges tasks.

## Configuration

The package is run with `npx` and configured exclusively through environment variables.

```bash
npx -y @queryjudge/mcp
```

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `QUERYJUDGE_BASE_URL` | yes | — | Instance root, e.g. `https://queryjudge.example.com`. Trailing slashes are trimmed. |
| `QUERYJUDGE_API_TOKEN` | yes | — | API token (`qj_` + 64 hex). Sent as `Authorization: Bearer …`. |
| `QUERYJUDGE_API_PREFIX` | no | `/v1` | API path prefix. Servers older than **2.5.0** serve only `/api`; set it to `/api` for those deployments. |
| `QUERYJUDGE_TIMEOUT_MS` | no | `10000` | Per-request timeout in milliseconds for ordinary API calls; must be a positive integer. CSV/label exports use the api-client's fixed 5-minute export timeout instead. |

If a required variable is missing or invalid, the process exits non-zero and prints copy-paste examples for Claude Code, Cursor, and Codex to stderr. Tokens are never printed or logged.

> **Upgrading from 0.1.x:** the server now speaks the versioned `/v1` API by default. If you run a QueryJudge server older than 2.5.0, keep the old behavior by setting `QUERYJUDGE_API_PREFIX=/api`.

### Claude Code

```bash
claude mcp add queryjudge \
  -e QUERYJUDGE_BASE_URL=https://queryjudge.example.com \
  -e "QUERYJUDGE_API_TOKEN=<your-token>" \
  -- npx -y @queryjudge/mcp
```

Or add the equivalent entry under `mcpServers` in `~/.claude.json`:

```json
{
  "mcpServers": {
    "queryjudge": {
      "command": "npx",
      "args": ["-y", "@queryjudge/mcp"],
      "env": {
        "QUERYJUDGE_BASE_URL": "https://queryjudge.example.com",
        "QUERYJUDGE_API_TOKEN": "<your-token>"
      }
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "queryjudge": {
      "command": "npx",
      "args": ["-y", "@queryjudge/mcp"],
      "env": {
        "QUERYJUDGE_BASE_URL": "https://queryjudge.example.com",
        "QUERYJUDGE_API_TOKEN": "<your-token>",
        "QUERYJUDGE_TIMEOUT_MS": "10000"
      }
    }
  }
}
```

### Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.queryjudge]
command = "npx"
args = ["-y", "@queryjudge/mcp"]
env = { QUERYJUDGE_BASE_URL = "https://queryjudge.example.com", QUERYJUDGE_API_TOKEN = "<your-token>", QUERYJUDGE_TIMEOUT_MS = "10000" }
```

## Tools

A token inherits its owner's roles and tenant scope exactly. Write operations generally require `tenant_admin` or `project_manager`; most reads are available to any authenticated user. Most reporting endpoints (`get_round_metrics`, `compare_rounds`, `get_query_judgments`, `get_round_qc`, `get_performance`, `get_performance_csv`, `search_judgments`, `list_audit_logs`) require `tenant_admin` or `project_manager`; `export_labels_csv` is the exception and is available to any authenticated user. A missing role comes back as the Worker's `403` unchanged.

The 34 operations tools are split into two tables below for readability — data/configuration and rounds/judging. Together with participation (8) and analysis (9) that is the three-group, 51-tool catalog.

### Participation (8 tools)

Taking the admission exam (`start_exam`, `next_exam_question`, `submit_exam_answer`) and reading your own assignments (`my_assignments`) are open to any authenticated user. Rating (`next_task`, `submit_task`) requires the `rater` role **and** a passed admission exam. Arbitration (`next_arbitration`, `submit_arbitration`) requires `arbitrator`, `tenant_admin`, or `project_manager`, and you must not have judged the case yourself.

| Tool | Description |
| --- | --- |
| `start_exam` | Start or resume the rater qualification exam; idempotent while a batch is unanswered. |
| `next_exam_question` | Fetch the next exam question, or the scored result once the batch is finished. |
| `submit_exam_answer` | Submit one exam answer; correctness is never revealed per question. |
| `next_task` | Claim the next rating task; returns `task: null` plus `qualification` (`required` or `suspended`) when blocked. |
| `submit_task` | Submit a judgment; any grade below 2 requires a non-empty reason. |
| `my_assignments` | List your own assignments, filterable by status and paginated. |
| `next_arbitration` | Fetch the next blind arbitration case; you must not have judged it. |
| `submit_arbitration` | Submit an arbitration ruling; grade and a non-empty reason are required. |

### Operations — data and configuration (18 tools)

| Tool | Description |
| --- | --- |
| `list_projects` | List every project in the tenant with its grading, dispatch, and QC config. |
| `get_project` | Fetch one project's full configuration. |
| `list_queries` | List a project's query library, paginated. |
| `import_queries` | Import queries from CSV or JSONL text (max 5 MB). |
| `list_query_sets` | List sampling sets with member and referenced-round counts. |
| `get_query_set` | Fetch a set's sampling spec and one page of member queries. |
| `create_query_set` | Draw and persist a sample using random, PPS, or stratified sampling. |
| `preview_query_set` | Dry-run a sampling spec without writing anything. |
| `update_query_set` | Rename or re-describe a set (members and spec are immutable). |
| `delete_query_set` | Delete an unreferenced set; `409 set_in_use` while a round uses it. |
| `list_golden_tasks` | List the golden-task bank, active and delisted. |
| `create_golden_task` | Add a golden task manually or from a finalized comparison pair. |
| `update_golden_task` | Edit a task's rationale or delist/relist it. |
| `list_search_sources` | List search sources; credentials are always masked. |
| `test_search_source` | Run one live source query (success and failure both return HTTP 200). |
| `list_search_source_templates` | List the built-in generic, Elasticsearch, and Solr templates. |
| `list_llm_configs` | List LLM judge configs; API keys are always masked. |
| `test_llm_config` | Run one live LLM annotation without persisting it. |

### Operations — rounds and judging (16 tools)

| Tool | Description |
| --- | --- |
| `list_rounds` | List a project's rounds with pair-status counts. |
| `get_round` | Fetch one round's basics by id. |
| `create_round` | Create a draft (file import) or collecting (search-source) round; judging mode is fixed at creation. |
| `start_round` | Start a draft round; blocked by `409 unresolved_invalidations` or `409 no_pairs`. |
| `get_round_progress` | Pair counts, completion percent, reuse, fetch, and (for managers) LLM tallies. |
| `import_results` | Import results into a draft round; triggers reuse detection and LLM enqueue. |
| `retry_round_fetch` | Retry failed or stranded search-fetch jobs. |
| `retry_llm_annotate` | Retry failed or stranded LLM annotation jobs. |
| `fallback_llm_to_human` | Demote pairs whose LLM votes will never finish to human judging. |
| `list_invalidations` | List invalidated pairs queued for review, with changed fingerprint fields. |
| `resolve_invalidations` | Batch rejudge or exempt invalidated pairs (draft rounds only). |
| `start_resample` | Start QC resampling of a done round. |
| `run_llm_calibration` | Calibrate one LLM config against active golden tasks. |
| `list_llm_calibrations` | List calibration runs with totals and accuracy. |
| `get_llm_calibration` | Fetch one calibration run plus per-item detail. |
| `retry_llm_calibration` | Retry failed or stranded calibration items. |

### Analysis (9 tools)

| Tool | Description |
| --- | --- |
| `get_round_metrics` | NDCG/Precision/MRR overall and by category/query type, with coverage. |
| `compare_rounds` | Per-query and overall NDCG comparison of two rounds at one cut-off. |
| `get_query_judgments` | Drill a round metric down to one query's ranked pairs and judgments. |
| `get_round_qc` | Agreement rate, Cohen's kappa, golden accuracy, suspensions, and alerts. |
| `get_performance` | Rater, arbitrator, and LLM-judge performance report. |
| `get_performance_csv` | The same performance report as raw CSV text. |
| `search_judgments` | Search judgment details by user and/or round, paginated. |
| `export_labels_csv` | Active gold labels as raw CSV text. |
| `list_audit_logs` | Audit trail, 50 rows per page, filterable by action/entity/time. |

CSV tools (`get_performance_csv`, `export_labels_csv`) return the Worker's text verbatim — do not parse them as JSON.

## Errors and troubleshooting

Tool failures are returned as MCP results with `isError: true` and text such as:

```text
error: forbidden (HTTP 403)
```

The stdio connection stays alive, and later calls are unaffected.

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `401 unauthorized` | Token is invalid, revoked, or its user was disabled. | Create a new token in `/settings/tokens` and update the client env. |
| `403 forbidden` | The token's account lacks the required role or project access. | Use an account with the right role, or ask a project manager for access. |
| `403 session_required` | A token was used against the token-management endpoints (`/api/tokens`). | Manage tokens from a browser session; tokens cannot manage tokens. |
| `{ "task": null, "qualification": "required" }` | The rater has not passed the project's admission exam. | Call `start_exam`, answer with `next_exam_question` / `submit_exam_answer`, then retry `next_task`. |
| `{ "task": null, "qualification": "suspended" }` | The circuit breaker suspended the rater after repeated golden-task errors. | Review the QC report; passing the exam again lifts the suspension. |
| `400 invalid_params` (with `issues`) | Arguments do not match the tool's input schema. | Compare the call with the tool schema; `issues` points at the offending field. |
| `error: timeout` | An ordinary request exceeded `QUERYJUDGE_TIMEOUT_MS`. | Raise the variable (large imports are the usual cause). CSV/label exports use a fixed 5-minute timeout. |
| `error: unexpected_html` | The server returned HTML instead of the API, usually because it predates 2.5.0 and does not serve `/v1`. | Set `QUERYJUDGE_API_PREFIX=/api` or upgrade the server. |
| `error: network_error: …` | Wrong base URL, TLS failure, or the instance is unreachable. | Check `QUERYJUDGE_BASE_URL` and network access. |
| `409 round_not_draft` / `round_not_done` / `round_collecting` | The operation is not valid for the round's current state. | Read the round status via `get_round` and adjust the workflow. |
| `409 unresolved_invalidations` | Invalidated pairs must be resolved before starting. | Call `list_invalidations` and `resolve_invalidations`. |
| `truncated: true` | The result exceeded 256 KB. | Narrow the query, lower `limit`, or page through with `offset`. |
| `404 not_found` | The id is unknown or belongs to another tenant. | List the resource first; cross-tenant ids are indistinguishable from missing ones. |

## Security

- The token is read from the environment only. It is never written to disk, included in URLs, or logged.
- Use a dedicated account per agent and grant the minimum role/membership it needs.
- Revoke a leaked token immediately in `/settings/tokens`; revocation takes effect on the next request.
- The server does not add a second permission model: every authorization decision remains the Worker's.

## Development

```bash
pnpm --filter @queryjudge/mcp build
pnpm --filter @queryjudge/mcp test
node scripts/e2e-mcp.mjs   # end-to-end smoke: real worker dev + stdio client + CLI baseline gate (from repo root)
```

## License

MIT. See [LICENSE](./LICENSE).
