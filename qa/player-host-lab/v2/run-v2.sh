#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${LUCKY_RULES_PATH:?Pin old rules.js}"
dir="$(mktemp -d)"; pid=''
cleanup(){ local rc=$?; trap - EXIT; if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true;wait "$pid" 2>/dev/null || true;fi; rm -rf -- "$dir"; exit "$rc"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
umask 077
openssl req -newkey rsa:2048 -nodes -x509 -sha256 -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1  -keyout "$dir/key.pem" -out "$dir/cert.pem" >/dev/null 2>&1
export LUCKY_LAB_TLS_KEY="$dir/key.pem" LUCKY_LAB_TLS_CERT="$dir/cert.pem"
# Prevent any inherited external TURN configuration.
unset LUCKY_LOCAL_TURN_PORT LUCKY_LOCAL_TURN_USER LUCKY_LOCAL_TURN_PASS
if [[ -n "${LUCKY_TURNSERVER:-}" ]]; then
 port=55889; first=56080; last=56179
 if [[ "${1:-}" == "relay-idle" ]];then port=55890; first=56180; last=56219;fi
 u="lab$(node -p "require('crypto').randomBytes(5).toString('hex')")"
 p="$(node -p "require('crypto').randomBytes(24).toString('hex')")"
 cat > "$dir/local.conf" <<CONF
listening-ip=127.0.0.1
relay-ip=127.0.0.1
listening-port=$port
min-port=$first
max-port=$last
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
 "$LUCKY_TURNSERVER" -c "$dir/local.conf" 2>"$dir/stderr" & pid=$!
 for _ in {1..15};do
  kill -0 "$pid" 2>/dev/null || { echo 'local coturn failed to start' >&2;exit 1; }
  if [[ -s "$dir/turn.pid" ]];then break;fi
  sleep 0.2
 done
 export LUCKY_LOCAL_TURN_PORT="$port" LUCKY_LOCAL_TURN_USER="$u" LUCKY_LOCAL_TURN_PASS="$p"
fi
case "${1:-integrated}" in
 integrated) timeout 80s node integrated.mjs;;
 relay-idle) timeout 55s node idle-turn.mjs;;
 *) exit 2;;
esac
