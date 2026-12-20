#!/bin/sh
# Native MLX and Next.js, both using the existing Curio Compose database.
set -eu
cd "$(dirname "$0")/.."
case "${1:-}" in backend|web) ;; *) echo 'Usage: scripts/local-demo.sh backend|web' >&2; exit 2 ;; esac
address=$(docker compose port postgres 5432)
case "$address" in 127.0.0.1:*) ;; *) echo 'Expected the loopback Curio PostgreSQL port.' >&2; exit 1 ;; esac
DATABASE_URL=$(docker compose exec -T postgres sh -c 'printf "%s\n" "$POSTGRES_USER" "$POSTGRES_PASSWORD" "$POSTGRES_DB"' | node -e '
  const [user, password, database] = require("fs").readFileSync(0, "utf8").trimEnd().split("\n");
  if (!user || !password || !database) process.exit(1);
  const url = new URL("postgresql://" + process.argv[1]);
  url.username = user; url.password = password; url.pathname = encodeURIComponent(database);
  process.stdout.write(url.href);
' "$address")
export DATABASE_URL DATABASE_URL_POOLED="$DATABASE_URL" STORAGE_PROVIDER=local LOCAL_STORAGE_PATH="$PWD/.storage"
export CURIO_BACKEND_URL=http://127.0.0.1:8100 LOCAL_EMBEDDING_URL=http://127.0.0.1:8100
# Use the documented token budget (older local configs used character counts).
export CHUNK_SIZE="${CHUNK_SIZE:-320}" CHUNK_OVERLAP="${CHUNK_OVERLAP:-48}"
if [ "$1" = backend ]; then
  cd optimized-worker
  export PORT=8100 CURIO_BIND_HOST=127.0.0.1
  exec .venv/bin/python -m worker.api.supervisor
fi
exec npm run dev -- --hostname 127.0.0.1 --port 3000
