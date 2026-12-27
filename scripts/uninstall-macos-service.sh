#!/usr/bin/env bash
# Stop and remove the macOS LaunchAgent installed by install-macos-service.sh.
# Gateway data (pairing state, camera names, cache, logs) is kept.
set -euo pipefail

LABEL="com.instaon.tv-gateway"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "Nothing to do: the macOS service only exists on macOS."
  exit 0
fi

DOMAIN="gui/$(id -u)"
if launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || launchctl unload "$PLIST" >/dev/null 2>&1; then
  echo "Stopped $LABEL."
else
  echo "$LABEL was not loaded (or already stopped)."
fi

if [ -f "$PLIST" ]; then
  rm -f "$PLIST"
  echo "Removed $PLIST."
fi

echo "Gateway data in $ROOT/gateway/data was left untouched."
echo "To remove it too: rm -rf \"$ROOT/gateway/data\""
