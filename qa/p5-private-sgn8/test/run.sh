#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
test -n "${PGBIN:-}"
root="$(cd "$here/.." && pwd)"
if [[ -d "$root/private-sgn8-dist" ]]; then runtime="$root/private-sgn8-dist"; else runtime="$(realpath "$root/../../private-sgn8-dist")"; fi
export LUCKY_REHEARSAL_RUNTIME="$runtime"
export LUCKY_REHEARSAL_MODE=natural
bash "$here/run-local.sh"
