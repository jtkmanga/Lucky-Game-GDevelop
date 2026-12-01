#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
dir="$(mktemp -d)"
trap 'rm -rf -- "$dir"' EXIT
umask 077
openssl req -newkey rsa:2048 -nodes -x509 -sha256 -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 \
 -keyout "$dir/key.pem" -out "$dir/cert.pem" >/dev/null 2>&1
export LUCKY_LAB_TLS_KEY="$dir/key.pem" LUCKY_LAB_TLS_CERT="$dir/cert.pem"
case "${1:-fanout}" in
 fanout) timeout 60s node fanout-test.mjs;;
 sockets) timeout 60s node socket-floor.mjs;;
 *) exit 2;;
esac
