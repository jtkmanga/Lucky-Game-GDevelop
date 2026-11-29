#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
: "${LUCKY_SOAK_BASE_RUNTIME:?path to c9362944 private-sg100-dist}"
: "${LUCKY_SOAK_BASE_CATALOG:?path to c9362944 QA catalog}"
case "${1:-}" in ''|--control) ;; *) exit 2 ;; esac
[ "$#" -le 1 ] || exit 2
want(){ test "$(git hash-object "$1")" = "$2" || { echo "Base checksum mismatch: $1" >&2; exit 1; }; }
want "$LUCKY_SOAK_BASE_RUNTIME/backend/railway/secure-server.cjs" f4e28beaec076c8598f859d7c6f5fcbcd1267d2c
want "$LUCKY_SOAK_BASE_RUNTIME/compiled-run.json" 5dd2ebcb3cbab180b61a8babb26f0d4d7a848a61
want "$LUCKY_SOAK_BASE_CATALOG/catalog-prepare.sql.in" 00cd67fe6e5bd2663228da1b20b8705f0dfbb566
want "$LUCKY_SOAK_BASE_CATALOG/render-catalog.cjs" 076ef26940396c3d99d122aa552c5d2068769bac
want "$LUCKY_SOAK_BASE_CATALOG/catalog-retire.sql.in" a397cc5fddee15bdc2e06d125e6f6da7e3e8d65c
want "$LUCKY_SOAK_BASE_CATALOG/catalog-drop.sql.in" 0d350c5ec8dfd3e30e8083b97cb6f66ad47ceb0b
temp="$(mktemp -d)"
trap 'rm -rf -- "$temp"' EXIT
cp -r "$LUCKY_SOAK_BASE_RUNTIME"/. "$temp"/
export LUCKY_REHEARSAL_RUNTIME="$temp"
export LUCKY_REHEARSAL_CATALOG="$(realpath "$LUCKY_SOAK_BASE_CATALOG")"
if [[ ${1:-} != --control ]]; then
 patch --batch --fuzz=0 --directory "$temp" -p1 < "$here/terminal-rematch.patch"
fi
bash "$here/test/run-local.sh"
