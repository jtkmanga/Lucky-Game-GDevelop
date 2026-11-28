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
  -f "$here/../p5-durable-d15/bootstrap.sql" -f "$sql/001_game_private_schema.sql" -f "$sql/002_room_lease_draft.sql" \
  -f "$sql/003_turn_receipts_draft.sql" -f "$sql/004_railway_runtime_access_PROPOSAL.sql" \
  -f "$sql/005_restricted_login_no_password.sql" -f "$here/../p5-durable-d15/vip-bootstrap.sql" -f "$here/../p5-durable-d15/schema.sql" -f "$here/../p5-relay-d15/mailbox.sql" -f "$here/shared-fixture.sql"
printf "ALTER ROLE lucky_game_server_login PASSWORD '%s';\n" "$password" |
 "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_queue_lab -d lucky_queue_qa
export LUCKY_QA_WORKER_URL="postgresql://lucky_game_server_login:$password@127.0.0.1:$port/lucky_queue_qa"
case "${LUCKY_QA_QUEUE_CASE:-sync}" in
 sync|contention) test_args=("$here/${LUCKY_QA_QUEUE_CASE:-sync}.test.cjs");;
 watch-race) test_args=(--test-name-pattern="registration settling during watch" "$here/sync.test.cjs");;
 rtt) export LUCKY_QA_MEASURE_RTT=1; test_args=(--test-name-pattern="RTT replay" "$here/sync.test.cjs");;
 *) exit 2;;
esac
LUCKY_QA_DATABASE_URL="postgresql://lucky_queue_lab:$password@127.0.0.1:$port/lucky_queue_qa" node --test "${test_args[@]}"
