#!/usr/bin/env bash
# Disposable local relay. No external TURN, STUN or public listener.
set -euo pipefail
cd "$(dirname "$0")"
: "${LUCKY_RULES_PATH:?Path to pinned backend/railway/rules.js}"
turn="${LUCKY_TURNSERVER:-turnserver}"
dir="$(mktemp -d)"
pid=''
cleanup(){ local rc=$?; trap - EXIT; if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true;wait "$pid" 2>/dev/null || true;fi; rm -rf -- "$dir"; exit "$rc"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
u="lab$(node -p "require('crypto').randomBytes(5).toString('hex')")"
p="$(node -p "require('crypto').randomBytes(24).toString('hex')")"
port="${LUCKY_LOCAL_TURN_PORT:-55888}"
[[ "$port" =~ ^55[0-9]{3}$ ]]
umask 077
cat > "$dir/local.conf" <<CONF
listening-ip=127.0.0.1
relay-ip=127.0.0.1
listening-port=$port
min-port=56000
max-port=56079
realm=lucky-loopback.invalid
fingerprint
lt-cred-mech
user=$u:$p
no-cli
no-tls
no-dtls
no-tcp
no-tcp-relay
no-multicast-peers
allow-loopback-peers
relay-threads=1
pidfile=$dir/turn.pid
no-stdout-log
simple-log
log-file=$dir/turn.log
CONF
"$turn" -c "$dir/local.conf" 2>"$dir/stderr" & pid=$!
for _ in {1..15}; do
 kill -0 "$pid" 2>/dev/null || { echo 'local coturn failed to start' >&2; exit 1; }
 if [[ -s "$dir/turn.pid" ]]; then break;fi
 sleep 0.2
done
LUCKY_LOCAL_TURN_PORT="$port" LUCKY_LOCAL_TURN_USER="$u" LUCKY_LOCAL_TURN_PASS="$p"  timeout 55s node node-rtc-test.mjs
