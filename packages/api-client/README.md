# @queryjudge/api-client

Typed HTTP client for the [QueryJudge](https://github.com/zecynx/queryjudge)
REST API. It is the single transport used by `@queryjudge/cli` and
`@queryjudge/mcp` and has no runtime dependencies — only the global `fetch` and
`AbortSignal.timeout`.

- Node.js **>= 20**.
- MIT licensed.
- ESM, ships `.d.ts` declarations.
- Defaults to the versioned `/v1` API; servers older than **2.5.0** serve only
  `/api`, selected through `apiPrefix`.

## Install

```bash
npm install @queryjudge/api-client
```

## Usage

```ts
import { createClient } from "@queryjudge/api-client";

const client = createClient({
  baseUrl: "https://queryjudge.example.com",
  token: process.env.QUERYJUDGE_API_TOKEN!,
});

const round = await client.rounds.get(process.env.QUERYJUDGE_ROUND_ID!);
const metrics = await client.rounds.metrics(round.id, {
  k: [10],
  perQuery: true,
});
const csv = await client.exports.labelsCsv(round.projectId);
```

`createClient` options:

| Option | Required | Default | Description |
| --- | --- | --- | --- |
| `baseUrl` | yes | — | Instance origin. Trailing slashes are trimmed. |
| `token` | yes | — | API token (`qj_` + 64 hex), sent as `Authorization: Bearer …`. |
| `apiPrefix` | no | `/v1` | Path prefix. Set `/api` for servers older than 2.5.0. A leading slash is added and a trailing slash removed. |
| `timeoutMs` | no | `10000` | Per-request timeout. Export methods override it with a 5-minute timeout. |
| `fetch` | no | `globalThis.fetch` | Injectable fetch for tests or custom runtimes. |

### Resources

The client exposes one method per endpoint used by the CLI and MCP:
`projects`, `queries`, `querySets`, `searchSources`, `goldenTasks`,
`llmConfigs`, `llmCalibrations`, `rounds`, `tasks`, `exam`, `arbitration`,
`judgments`, `qc`, `audit`, `performance`, and `exports`.

- `request`, `requestText`, and `requestBytes` are low-level escape hatches and
  are **not** covered by the compatibility promise. Prefer the resource methods.
- CSV/tar.gz exports (`exports.labelsCsv`, `exports.performanceCsv`,
  `exports.projectArchive`) use a fixed 5-minute request timeout so a large
  response is not aborted by the 10-second default.

### `apiPrefix` and old servers

```ts
const legacy = createClient({
  baseUrl: "https://queryjudge.example.com",
  token,
  apiPrefix: "/api",
});
```

`/api` is a frozen alias of `/v1` on 2.5.0 and later: same routes, status codes,
auth, and error envelope. Clients older than 2.5.0 do not understand `/v1`; a
Node server predating 2.5.0 may answer an authenticated `/v1/...` request with
the SPA `index.html`. The client detects a 2xx `text/html` response and throws
`unexpected_html` with the hint to upgrade or use `/api`.

## Errors

Failed responses become `ApiError`:

```ts
import { ApiError } from "@queryjudge/api-client";

try {
  await client.rounds.get("missing");
} catch (error) {
  if (error instanceof ApiError) {
    error.status; // HTTP status, e.g. 404
    error.code;   // Worker error code, e.g. "not_found"
    error.issues; // optional zod issues for 400 invalid_params
    error.message; // code, or a human hint for unexpected_html
  }
}
```

| Case | What is thrown |
| --- | --- |
| Non-2xx with `{ "error": "<code>" }` | `ApiError(status, code, code, issues?)`. |
| Non-2xx with a non-JSON or shape-less body | `ApiError(status, "http_<status>")`. |
| 2xx with `content-type: text/html` | `ApiError(status, "unexpected_html", <upgrade hint>)` — usually a pre-2.5.0 server. |
| Network / abort / TLS failure | The original error; any occurrence of the token in its message is replaced with `<redacted>`. |

No automatic retries are performed; callers decide whether to retry. The client
never logs or serializes the token, and it is removed from transport error
messages before they are rethrown.

## Metrics and `per_query`

`client.rounds.metrics(roundId, { k: [10], perQuery: true })` requests the
optional per-query breakdown added in 2.5.0. `RoundMetrics.per_query` is typed
as optional: a server older than 2.5.0 ignores the parameter and omits the
field, so consumers that need it (the CLI baseline) must check for it. Without
`perQuery`, the response keeps the 2.4.0 shape.

## License

MIT. See [LICENSE](./LICENSE).
