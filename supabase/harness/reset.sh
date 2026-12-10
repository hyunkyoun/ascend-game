#!/usr/bin/env bash
# Docker-free SQL harness: applies a stub of the Supabase platform schemas (auth, vault, cron, net,
# roles, default privileges), every migration and seed.sql to a plain Postgres 15+ server, so that
# smoke.sql can be run against it. NOT a substitute for `npx supabase db reset`; it exists so
# migrations and policies can be checked when Docker is unavailable.
#
#   PSQL=/path/to/psql PGPORT=55432 bash supabase/harness/reset.sh
#   psql -h 127.0.0.1 -p 55432 -U postgres -d postgres -q -X -t -f supabase/harness/smoke.sql
#
# It DROPS and recreates the database named "postgres" on the target server: point it at a
# throwaway cluster, e.g.
#   initdb -D /tmp/pg -U postgres -A trust && pg_ctl -D /tmp/pg -o "-p 55432" -l /tmp/pg.log start
set -euo pipefail
H="$(cd "$(dirname "$0")" && pwd)"
REPO="${1:-$H/../..}"
PSQL_BIN="${PSQL:-psql}"
export PGHOST="${PGHOST:-127.0.0.1}" PGPORT="${PGPORT:-55432}" PGUSER="${PGUSER:-postgres}"
run() { "$PSQL_BIN" -v ON_ERROR_STOP=1 -q -X "$@"; }
run -d template1 -c "drop database if exists postgres with (force)" -c "create database postgres"
for r in anon authenticated service_role; do run -d template1 -c "drop role if exists $r" >/dev/null 2>&1 || true; done
run -d postgres -f "$H/00_supabase_stub.sql"
for f in "$REPO"/supabase/migrations/*.sql; do
  echo "== $(basename "$f")"
  # pg_cron / pg_net are not installed here: the stub provides cron.schedule / net.http_post.
  sed -e 's/^create extension if not exists pg_cron;/-- (harness) pg_cron stubbed/' \
      -e 's/^create extension if not exists pg_net with schema extensions;/-- (harness) pg_net stubbed/' "$f" \
    | run -d postgres -f -
done
echo "== seed.sql"
run -d postgres -f "$REPO/supabase/seed.sql" >/dev/null
echo "RESET OK"
