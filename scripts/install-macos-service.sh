#!/usr/bin/env bash
# Install (or reinstall) the InstaOn TV Gateway as a macOS LaunchAgent so it
# starts automatically at login and restarts if it crashes.
#
#   npm run service:install
#
# The agent runs: node gateway/src/index.js  (live mode, reads gateway/.env)
# Logs:           gateway/data/gateway.log
set -euo pipefail

LABEL="com.instaon.tv-gateway"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DATA_DIR="$ROOT/gateway/data"
LOG_FILE="$DATA_DIR/gateway.log"

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
warn() { printf 'warning: %s\n' "$*" >&2; }

[ "$(uname -s)" = "Darwin" ] || die "The macOS service installer only works on macOS."

NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || die "node was not found in PATH."
NODE_BIN="$(cd "$(dirname "$NODE_BIN")" && pwd)/$(basename "$NODE_BIN")"
NODE_DIR="$(dirname "$NODE_BIN")"

if [ ! -d "$ROOT/node_modules" ]; then
  echo "==> Installing npm dependencies"
  npm install --no-audit --no-fund
fi

if [ ! -f "$ROOT/app/dist/index.html" ]; then
  echo "==> Building the TV app (served by the gateway)"
  npm run app:build
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  warn "ffmpeg was not found in PATH. Live camera streams and playback need it (brew install ffmpeg)."
fi

FFMPEG_DIR=""
if FFMPEG_BIN="$(command -v ffmpeg 2>/dev/null)"; then
  FFMPEG_DIR="$(dirname "$FFMPEG_BIN")"
fi
# launchd starts jobs with a minimal PATH; include the Node, FFmpeg and Homebrew locations.
PLIST_PATH="$NODE_DIR${FFMPEG_DIR:+:$FFMPEG_DIR}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

mkdir -p "$HOME/Library/LaunchAgents" "$DATA_DIR"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$NODE_BIN")</string>
    <string>$(xml_escape "$ROOT/gateway/src/index.js")</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml_escape "$PLIST_PATH")</string>
    <key>NODE_ENV</key>
    <string>production</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG_FILE")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG_FILE")</string>
</dict>
</plist>
EOF
plutil -lint "$PLIST" >/dev/null || die "Generated plist is invalid: $PLIST"

DOMAIN="gui/$(id -u)"
echo "==> Installing LaunchAgent $LABEL"
launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
sleep 1
launchctl enable "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl kickstart -k "$DOMAIN/$LABEL" >/dev/null 2>&1 || true

# Wait for the gateway to answer.
HEALTH_OK=0
for _ in $(seq 1 40); do
  if curl -fsS --max-time 2 "http://127.0.0.1:8787/api/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 0.25
done

echo
if [ "$HEALTH_OK" = "1" ]; then
  echo "Gateway is running as a background service."
  echo "  plist : $PLIST"
  echo "  logs  : $LOG_FILE"
else
  warn "The service was loaded but http://127.0.0.1:8787/api/health is not responding yet."
  warn "Check the log: tail -n 50 \"$LOG_FILE\""
fi

if [ ! -f "$ROOT/gateway/.env" ] || ! grep -qE '^[[:space:]]*NVR_PASSWORD=.+' "$ROOT/gateway/.env"; then
  echo
  warn "gateway/.env has no NVR_PASSWORD yet, so live cameras are not configured."
  warn "Create gateway/.env from gateway/.env.example, add the recorder login, then run:"
  warn "  launchctl kickstart -k $DOMAIN/$LABEL"
fi

echo
"$NODE_BIN" "$ROOT/gateway/src/print-pair-code.js" || true
echo
echo "Useful commands:"
echo "  tail -f \"$LOG_FILE\"                         # follow logs"
echo "  launchctl kickstart -k $DOMAIN/$LABEL        # restart"
echo "  npm run service:uninstall                    # stop and remove"
