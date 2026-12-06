# @queryjudge/cli

Command-line client for QueryJudge CI regression workflows.

```sh
qj config set --base-url https://queryjudge.example.com --token qj_...
qj config show
```

Configuration is read from flags, then `QUERYJUDGE_*` environment variables,
then `$XDG_CONFIG_HOME/queryjudge/config.json` (falling back to
`~/.config/queryjudge/config.json`). The config file is written with owner-only
permissions and tokens are redacted in command output.

The `qj` binary targets Node.js 20 or newer.
