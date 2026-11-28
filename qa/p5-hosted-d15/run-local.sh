#!/usr/bin/env bash
set -euo pipefail
: "${PGBIN:?set PGBIN to PostgreSQL 17 bin directory}"
port="${LUCKY_QA_PORT:-55487}"
scratch="$(mktemp -d)"
stop() { "$PGBIN/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null 2>&1 || true; rm -rf "$scratch"; }
trap stop EXIT
password="$(node -p "require('node:crypto').randomBytes(20).toString('hex')")"
printf '%s\n' "$password" >"$scratch/password"
"$PGBIN/initdb" -D "$scratch/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$scratch/password" -U lucky_queue_lab >/dev/null
"$PGBIN/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-p $port -h 127.0.0.1 -k ''" -w start >/dev/null
export PGPASSWORD="$password"
"$PGBIN/createdb" -h 127.0.0.1 -p "$port" -U lucky_queue_lab lucky_queue_qa
here="$(cd "$(dirname "$0")" && pwd)"
sql="$here/../../backend/supabase"
"$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_queue_lab -d lucky_queue_qa \
 -f "$here/bootstrap.sql" -f "$sql/001_game_private_schema.sql" -f "$sql/002_room_lease_draft.sql" -f "$sql/003_turn_receipts_draft.sql"
export LUCKY_QA_WORKER_URL="postgresql://lucky_p5_qa_write_lab:$password@127.0.0.1:$port/lucky_queue_qa"
test_args=()
if [[ ${LUCKY_QA_PHASES:-0} = 1 ]]; then test_args+=(--test-name-pattern="profile first playable"); fi
LUCKY_QA_DATABASE_URL="postgresql://lucky_queue_lab:$password@127.0.0.1:$port/lucky_queue_qa" node --test "${test_args[@]}" "$here/hosted.test.cjs"
