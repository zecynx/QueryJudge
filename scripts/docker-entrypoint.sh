#!/bin/sh
set -eu
if [ -n "${DATABASE_URL:-}" ]; then
  exec node /app/dist/server-pg.mjs
fi
exec node /app/dist/server.mjs
