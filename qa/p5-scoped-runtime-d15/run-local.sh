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
"$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_queue_lab -d lucky_queue_qa -f "$here/../p5-host-preflight-d15/fixture.sql"
sql="$here/../../backend/supabase"
"$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_queue_lab -d lucky_queue_qa \
 -f "$here/../p5-host-preflight-d15/bootstrap-writer.sql" -f "$sql/001_game_private_schema.sql" -f "$sql/002_room_lease_draft.sql" \
 -f "$sql/003_turn_receipts_draft.sql" -f "$here/../p5-host-preflight-d15/write-scope.PROPOSAL.sql"
printf 'CREATE ROLE lucky_game_runtime NOLOGIN;\n' | "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_queue_lab -d lucky_queue_qa
"$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_queue_lab -d lucky_queue_qa \
 -f "$here/../p5-durable-d15/schema.sql" -f "$here/../p5-relay-d15/mailbox.sql" \
 -f "$here/../p5-queue-int-d15/shared-fixture.sql" -f "$here/queue-relay-scope.PROPOSAL.sql"
printf "ALTER ROLE lucky_p5_qa_write_lab LOGIN PASSWORD '%s';\n" "$password" | \
 "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$port" -U lucky_queue_lab -d lucky_queue_qa
export LUCKY_QA_WORKER_URL="postgresql://lucky_p5_qa_write_lab:$password@127.0.0.1:$port/lucky_queue_qa"
LUCKY_QA_DATABASE_URL="postgresql://lucky_queue_lab:$password@127.0.0.1:$port/lucky_queue_qa" node --test "$here/scoped-runtime.test.cjs"
