#!/usr/bin/env bash
# End-to-end smoke test: builds the TV app, starts a throwaway demo gateway in a
# temporary data folder and drives the real UI in headless Chrome (puppeteer).
#
#   npm run test:smoke
#
# Env:
#   GATEWAY_URL=http://127.0.0.1:8787   reuse a running demo gateway (and set
#   GATEWAY_STATE_FILE=/path/state.json  if its data folder is not gateway/data)
#   SHOT_DIR=build/smoke-shots           where screenshots are written
#   HEADFUL=1                           watch the browser run
#   CHROME_PATH=/path/to/chrome         override the local Chrome binary
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ ! -x "$ROOT/node_modules/.bin/ares-package" ] || [ ! -d "$ROOT/node_modules/puppeteer-core" ]; then
  echo "==> Installing npm dependencies"
  npm install --no-audit --no-fund
fi

echo "==> Building TV app"
npm run app:build

DEMO_DIR="${DEMO_DIR:-$ROOT/gateway/data/demo}"
if [ ! -f "$DEMO_DIR/manifest.json" ]; then
  echo "==> Generating demo assets"
  node "$ROOT/scripts/generate-demo-assets.mjs"
fi

export SHOT_DIR="${SHOT_DIR:-$ROOT/build/smoke-shots}"
mkdir -p "$SHOT_DIR"

if [ -n "${GATEWAY_URL:-}" ]; then
  echo "==> Using running demo gateway at $GATEWAY_URL"
  exec node "$ROOT/scripts/browser-smoke.mjs"
fi

TMP_DATA="$(mktemp -d "${TMPDIR:-/tmp}/instaon-smoke.XXXXXX")"
PORT="$(node -e 'const net=require("node:net");const s=net.createServer();s.once("error",()=>process.exit(1));s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')"
GATEWAY_PID=""
cleanup() {
  if [ -n "$GATEWAY_PID" ] && kill -0 "$GATEWAY_PID" 2>/dev/null; then
    kill "$GATEWAY_PID" 2>/dev/null || true
    wait "$GATEWAY_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP_DATA"
}
trap cleanup EXIT

echo "==> Starting throwaway demo gateway on 127.0.0.1:$PORT"
DATA_DIR="$TMP_DATA" DEMO_DIR="$DEMO_DIR" node "$ROOT/gateway/src/index.js" --demo --host 127.0.0.1 --port "$PORT" \
  >"$TMP_DATA/gateway.log" 2>&1 &
GATEWAY_PID=$!

READY=0
for _ in $(seq 1 100); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  if ! kill -0 "$GATEWAY_PID" 2>/dev/null; then
    break
  fi
  sleep 0.1
done
if [ "$READY" != "1" ]; then
  echo "error: demo gateway failed to start:" >&2
  cat "$TMP_DATA/gateway.log" >&2 || true
  exit 1
fi

GATEWAY_URL="http://127.0.0.1:$PORT" GATEWAY_STATE_FILE="$TMP_DATA/state.json" node "$ROOT/scripts/browser-smoke.mjs"
