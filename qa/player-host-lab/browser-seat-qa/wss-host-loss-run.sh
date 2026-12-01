#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${LUCKY_CHROMIUM:?Path to existing Chromium headless shell}"
dir="$(mktemp -d)"
trap 'rm -rf -- "$dir"' EXIT
trap 'exit 130' INT TERM
umask 077
openssl req -newkey rsa:2048 -nodes -x509 -sha256 -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 -keyout "$dir/key.pem" -out "$dir/cert.pem" >/dev/null 2>&1
LUCKY_LAB_TLS_KEY="$dir/key.pem" LUCKY_LAB_TLS_CERT="$dir/cert.pem" timeout 45s node wss-host-loss-run.mjs
