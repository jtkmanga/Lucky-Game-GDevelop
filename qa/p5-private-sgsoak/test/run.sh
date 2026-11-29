#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
test -n "${PGBIN:-}"
root="$(cd "$here/.." && pwd)"
if [[ -d "$root/private-sgsoak-dist" ]]; then runtime="$root/private-sgsoak-dist"; else runtime="$(realpath "$root/../../private-sgsoak-dist")"; fi
export LUCKY_REHEARSAL_RUNTIME="$runtime"
export LUCKY_REHEARSAL_MODE="${LUCKY_REHEARSAL_MODE:-natural}"
bash "$here/run-local.sh"
