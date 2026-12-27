#!/usr/bin/env bash
# Build the TV web app and package it as a webOS .ipk for LG TVs (webOS 22+).
# Output: dist/com.instaon.tv_<version>_all.ipk
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

STAGE="$ROOT/build/webos"
OUT_DIR="$ROOT/dist"
ARES_BIN="$ROOT/node_modules/.bin/ares-package"

if [ ! -d "$ROOT/node_modules" ]; then
  echo "==> Installing npm dependencies"
  npm install
fi

if [ ! -x "$ARES_BIN" ]; then
  echo "error: ares-package not found. Run 'npm install' first." >&2
  exit 1
fi

if [ -z "${VITE_DEFAULT_GATEWAY_URL:-}" ] && [ -n "${DEFAULT_GATEWAY_URL:-}" ]; then
  export VITE_DEFAULT_GATEWAY_URL="$DEFAULT_GATEWAY_URL"
fi
if [ -n "${VITE_DEFAULT_GATEWAY_URL:-}" ]; then
  echo "==> Building TV app (Vite) — default gateway $VITE_DEFAULT_GATEWAY_URL"
else
  echo "==> Building TV app (Vite)"
fi
npm run app:build

echo "==> Staging webOS app"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R "$ROOT/app/dist/." "$STAGE/"

echo "==> Generating appinfo.json, icons and splash screen"
node "$ROOT/scripts/generate-webos-assets.mjs" "$STAGE"

echo "==> Packaging .ipk"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
"$ARES_BIN" "$STAGE" -o "$OUT_DIR"

IPK="$(ls -1t "$OUT_DIR"/*.ipk | head -n 1)"
if [ -z "$IPK" ] || [ ! -f "$IPK" ]; then
  echo "error: ares-package did not produce an .ipk in $OUT_DIR" >&2
  exit 1
fi

SIZE="$(du -h "$IPK" | cut -f1 | tr -d ' ')"
echo
echo "Packaged: $IPK ($SIZE)"
echo "Install on a TV in Developer Mode:  npx ares-install --device tv \"$IPK\""
echo "Then launch it from the TV launcher (or: npx ares-launch --device tv com.instaon.tv)"
