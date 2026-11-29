#!/usr/bin/env bash
set -euo pipefail
: "${PGBIN:?set PGBIN to PostgreSQL 17 binary directory}"
here="$(cd "$(dirname "$0")" && pwd)"
scratch="$(mktemp -d)"
stop() {
  if [[ -e "$scratch/db/postmaster.pid" ]] &&
     ! "$PGBIN/pg_ctl" -D "$scratch/db" -m fast -w stop >/dev/null 2>&1; then
    echo 'Disposable cluster did not stop; scratch preserved' >&2
    return 1
  fi
  rm -rf -- "$scratch" || return 1
  [[ ! -e "$scratch" ]] || return 1
  printf 'P5_CLUSTER_TEARDOWN {"clusterStopped":true,"scratchRemoved":true}\n'
}
trap 'rc=$?; trap - EXIT; if ! stop; then exit 1; fi; exit "$rc"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
port="${LUCKY_QA_PORT:-55484}"
[[ "$port" =~ ^[0-9]{4,5}$ ]]
pw="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
writer="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
printf '%s\n' "$pw" > "$scratch/password"
"$PGBIN/initdb" -D "$scratch/db" --no-locale --encoding=UTF8 --auth=scram-sha-256 --pwfile="$scratch/password" -U lucky_multiwriter_operator >/dev/null
"$PGBIN/pg_ctl" -D "$scratch/db" -l "$scratch/server.log" -o "-p $port -h 127.0.0.1 -k ''" -w start >/dev/null
dbflag=(-h 127.0.0.1 -p "$port" -U lucky_multiwriter_operator)
PGPASSWORD="$pw" "$PGBIN/createdb" "${dbflag[@]}" lucky_multiwriter_qa
PGPASSWORD="$pw" "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 "${dbflag[@]}" -d lucky_multiwriter_qa -f "$here/isolated-scope.sql"
printf "ALTER ROLE p5_lab_writer LOGIN PASSWORD '%s';\n" "$writer" | PGPASSWORD="$pw" "$PGBIN/psql" -Xq -v ON_ERROR_STOP=1 "${dbflag[@]}" -d lucky_multiwriter_qa
LUCKY_MULTI_ADMIN="postgresql://lucky_multiwriter_operator:$pw@127.0.0.1:$port/lucky_multiwriter_qa" \
LUCKY_MULTI_WRITER="postgresql://p5_lab_writer:$writer@127.0.0.1:$port/lucky_multiwriter_qa" node --test "$here/scope.test.cjs"
