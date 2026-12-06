# @queryjudge/cli

Command-line client for [QueryJudge](https://github.com/zecynx/queryjudge) CI
regression workflows: create and wait for an evaluation round, export metrics
or labels, save a baseline snapshot, and compare a new round against it with a
non-zero exit code on regression.

- Node.js **>= 20**.
- MIT licensed.
- No third-party runtime dependencies; all HTTP goes through the
  zero-dependency `@queryjudge/api-client`.
- Talks to the versioned `/v1` API by default. Servers older than **2.5.0**
  serve only `/api`; pass `--api-prefix /api` or set
  `QUERYJUDGE_API_PREFIX=/api` for those deployments.

## Install

```bash
npm install -g @queryjudge/cli
qj --version

# or run without installing
npx -y -p @queryjudge/cli qj --help
```

## Configure

Create an API token in QueryJudge under **Settings → API tokens**
(`/settings/tokens`) and store it once:

```bash
qj config set --base-url https://queryjudge.example.com --token qj_...
qj config show   # token is redacted to its last four characters
qj config path   # prints the config file path
```

`config set` writes `$XDG_CONFIG_HOME/queryjudge/config.json`, falling back to
`~/.config/queryjudge/config.json`. The directory is created `0700` and the file
`0600`; an existing file is replaced atomically. Pass `--api-prefix /api` to
store a legacy prefix.

Configuration precedence:

1. command-line flags (`--base-url`, `--token`, `--api-prefix`, `--config`)
2. environment variables (`QUERYJUDGE_BASE_URL`, `QUERYJUDGE_API_TOKEN`,
   `QUERYJUDGE_API_PREFIX`, `QUERYJUDGE_TIMEOUT_MS`)
3. the config file

`QUERYJUDGE_TIMEOUT_MS` is the per-request HTTP timeout (default `10000`).
`--timeout <seconds>` is the whole-command budget (default `1800`); they are
independent. `--interval <seconds>` controls polling (default `5`).

## Commands

### `round`

```bash
# Create a draft round (file-import workflow), start it, and wait until done.
qj round create --project "$PROJECT" --name "checkout-$GITHUB_SHA" --start --wait

# Search-source round: create collecting → poll to draft → start → wait.
qj round create --project "$PROJECT" --name "ci-$GITHUB_SHA" \
  --search-source "$SOURCE" --query-set "$SET" --top-n 20 --start --wait

# Run the steps separately when CI wants its own visibility.
qj round start "$ROUND"
qj round wait "$ROUND"
```

`--judging '<json>'` forwards a judging mode (for example
`{"mode":"human_llm","llm_config_ids":["..."]}`). `round wait` exits 3
immediately if the round is still `draft`/`collecting` (a human or `--start` must
start it) and keeps polling while it is `rating`/`arbitrating`.

### `export`

```bash
# Metrics as JSON (default) or CSV (query rows plus an OVERALL row).
qj export metrics "$ROUND" --k 10 --format json
qj export metrics "$ROUND" --k 10 --format csv -o metrics.csv

# Active gold labels (CSV with BOM; defaults to labels.csv).
qj export labels --project "$PROJECT" -o labels.csv

# Performance report (defaults to stdout for CSV, JSON by default).
qj export performance --project "$PROJECT" --format csv -o performance.csv

# Full project archive (tar.gz; defaults to export.tar.gz).
qj export project "$PROJECT" -o project.tar.gz
```

`-o -` writes to stdout. Relative paths resolve against the current directory.
Writes go through a sibling temp file and rename, so a failed export never
truncates an existing file.

### `baseline save`

```bash
qj baseline save "$ROUND" -o ci-baseline.json
```

The round must be `done`. The command fetches metrics with `per_query=1` and
writes a `queryjudge.baseline/v1` snapshot containing the actual `k`, `gain`,
`weight` and `relevance_threshold` returned by the server, the overall NDCG, and
one row per query. The snapshot has no credentials or endpoint and is safe to
commit or upload as a CI artifact.

### `compare`

```bash
# Against another completed round in the same project.
qj compare "$ROUND" --baseline-round "$BASELINE_ROUND" --max-drop 0.02

# Against a committed snapshot.
qj compare "$ROUND" --baseline ci-baseline.json --max-drop 0.02
```

The current round must be `done`, and a round baseline must belong to the same
project. A drop is a regression when `delta < -max_drop`; exactly at the
threshold passes. `--max-query-drop <x>` additionally gates every shared query
(off by default). `--overall-only` skips per-query gating and rejects
`--max-query-drop`. `--json` emits a stable `queryjudge.comparison/v1` object.

```bash
# Typical CI gate: the exit code is the gate.
qj compare "$ROUND" --baseline ci-baseline.json --max-drop 0.02
```

### `config`

```bash
qj config set --base-url https://queryjudge.example.com --token qj_...
qj config show     # effective config, token redacted
qj config path     # config file path
```

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success; `compare` found no regression. |
| `1` | Regression detected by `compare` (overall or per-query gate). |
| `2` | Usage, configuration, snapshot-format, or precondition error (unknown flag, missing config, round not `done`, cross-project comparison, self-comparison, unsupported snapshot version, conflicting snapshot settings). |
| `3` | Runtime error while talking to the API: non-2xx response, network failure, timeout, missing metrics, or a pre-2.5.0 server that ignored `per_query`/`k`. |

A pre-2.5.0 server that returns the SPA HTML for `/v1/...` surfaces as
`unexpected_html` (exit 3) with the hint to upgrade or set
`QUERYJUDGE_API_PREFIX=/api`.

## CI example

```bash
#!/usr/bin/env bash
set -euo pipefail

export QUERYJUDGE_BASE_URL="https://queryjudge.example.com"
export QUERYJUDGE_API_TOKEN="$QUERYJUDGE_TOKEN"

ROUND=$(qj round create --project "$PROJECT" --name "ci-$GITHUB_SHA" \
  --search-source "$SOURCE" --query-set "$SET" --start --wait --json \
  | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).round_id')
qj compare "$ROUND" --baseline ci-baseline.json --max-drop 0.02
```

`round create --json` prints `{"round_id":"…","status":"done"}`, so CI can
capture the id without scraping human output. A non-zero `compare` exit fails
the job.

## Development

```bash
pnpm --filter @queryjudge/cli build
pnpm --filter @queryjudge/cli test
```

The built bin is `dist/index.js`; the package build sets its executable bit.
