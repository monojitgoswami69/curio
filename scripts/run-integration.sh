#!/usr/bin/env bash
# Full integration verification: throwaway Postgres, fresh schema + seed,
# dev server, live checks (scoping, quiz lifecycle, assignments, gaps,
# notifications, pagination), teardown.
set -e
cd "$(dirname "$0")/.."

DB_NAME=siksha_saathi
CONTAINER=siksha-int-pg

cleanup() {
  pkill -f "next dev -p 3007" 2>/dev/null || true
  docker rm -f -v $CONTAINER >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "🚀 Starting throwaway Postgres..."
docker run --rm -d --name $CONTAINER \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=$DB_NAME \
  -p 127.0.0.1:5432:5432 pgvector/pgvector:pg16 >/dev/null
sleep 4

echo "🧩 Extensions + schema + seed..."
node db-scripts/ensure-extensions.mjs
npx drizzle-kit push --force >/dev/null
SEED_ADMIN_PASSWORD=integration-admin-123 node db-scripts/seed.mjs >/dev/null

echo "🖥️  Starting dev server on :3007..."
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/$DB_NAME" \
  npx next dev -p 3007 > /tmp/integration-dev.log 2>&1 &
for i in $(seq 1 45); do grep -q "Ready" /tmp/integration-dev.log 2>/dev/null && break; sleep 1; done
grep -q "Ready" /tmp/integration-dev.log || { echo "❌ dev server failed"; tail -20 /tmp/integration-dev.log; exit 1; }

echo "🧪 Running integration checks..."
node --env-file=.env.local tests/integration/checks.mjs
