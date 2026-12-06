# @queryjudge/api-client

Typed HTTP client for the QueryJudge REST API. It is shared by the QueryJudge
CLI and MCP server and has no runtime dependencies.

## Usage

```ts
import { createClient } from "@queryjudge/api-client";

const client = createClient({
  baseUrl: "https://queryjudge.example.com",
  token: process.env.QUERYJUDGE_API_TOKEN!,
});

const projects = await client.request("GET", "/projects");
```

Requests target the versioned `/v1` API by default. The frozen `/api` alias is
available through `apiPrefix` (or `QUERYJUDGE_API_PREFIX` in the CLI/MCP
configuration):

```ts
const client = createClient({
  baseUrl: "https://queryjudge.example.com",
  token,
  apiPrefix: "/api",
});
```

`request`, `requestText`, and `requestBytes` are low-level escape hatches and
are not covered by the compatibility promise; application code should prefer
the resource methods (`client.rounds`, `client.projects`, ...) once available.

## License

MIT
