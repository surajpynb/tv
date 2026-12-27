#!/usr/bin/env bash
# One-time setup for the InstaOn TV gateway on macOS / Linux.
# Installs npm dependencies, checks FFmpeg and makes sure the go2rtc and dh-fwd
# binaries exist in third_party/.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

GO2RTC_VERSION="${GO2RTC_VERSION:-1.11.0}"
GO2RTC_BIN="$ROOT/third_party/go2rtc/go2rtc"
DH_FWD_BIN="$ROOT/third_party/bin/dh-fwd"
DH_FWD_SRC="$ROOT/third_party/dh-fwd-src"

say() { printf '\n==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------
# 1. Node.js
# ---------------------------------------------------------------------------
command -v node >/dev/null 2>&1 || die "Node.js 20+ is required (https://nodejs.org)."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  die "Node.js 20+ is required (found $(node --version))."
fi
echo "Node.js $(node --version) at $(command -v node)"

# ---------------------------------------------------------------------------
# 2. npm dependencies
# ---------------------------------------------------------------------------
say "Installing npm dependencies"
npm install --no-audit --no-fund

# ---------------------------------------------------------------------------
# 3. FFmpeg
# ---------------------------------------------------------------------------
say "Checking FFmpeg"
if command -v ffmpeg >/dev/null 2>&1; then
  echo "ffmpeg: $(command -v ffmpeg) ($(ffmpeg -version 2>/dev/null | head -n 1 | cut -d' ' -f1-3))"
else
  if [ "$(uname -s)" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
    echo "FFmpeg not found — installing with Homebrew (this can take a few minutes)…"
    brew install ffmpeg
  else
    die "FFmpeg is required for camera streams and recorded playback. Install it (macOS: brew install ffmpeg, Debian/Ubuntu: sudo apt install ffmpeg) and re-run."
  fi
fi

# ---------------------------------------------------------------------------
# 4. go2rtc (stream server)
# ---------------------------------------------------------------------------
say "Checking go2rtc"
if [ -x "$GO2RTC_BIN" ] && "$GO2RTC_BIN" --version >/dev/null 2>&1; then
  echo "go2rtc: $("$GO2RTC_BIN" --version 2>&1 | head -n 1)"
else
  OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
  ARCH="$(uname -m)"
  case "$OS/$ARCH" in
    darwin/arm64) ASSET="go2rtc_darwin_arm64.tar.gz" ;;
    darwin/x86_64) ASSET="go2rtc_darwin_amd64.tar.gz" ;;
    linux/x86_64) ASSET="go2rtc_linux_amd64.tar.gz" ;;
    linux/aarch64|linux/arm64) ASSET="go2rtc_linux_arm64.tar.gz" ;;
    linux/armv7l|linux/armv6l) ASSET="go2rtc_linux_arm.tar.gz" ;;
    *) die "No prebuilt go2rtc for $OS/$ARCH. Download it manually from https://github.com/AlexxIT/go2rtc/releases and place it at $GO2RTC_BIN." ;;
  esac
  URL="https://github.com/AlexxIT/go2rtc/releases/download/v${GO2RTC_VERSION}/${ASSET}"
  echo "Downloading go2rtc v${GO2RTC_VERSION} (${ASSET})…"
  TMPDIR_GO2RTC="$(mktemp -d "${TMPDIR:-/tmp}/instaon-go2rtc.XXXXXX")"
  trap 'rm -rf "$TMPDIR_GO2RTC"' EXIT
  curl -fL --retry 3 --connect-timeout 15 -o "$TMPDIR_GO2RTC/$ASSET" "$URL"
  tar -xzf "$TMPDIR_GO2RTC/$ASSET" -C "$TMPDIR_GO2RTC"
  FOUND="$(find "$TMPDIR_GO2RTC" -type f -name go2rtc | head -n 1)"
  [ -n "$FOUND" ] || die "go2rtc binary not found in downloaded archive."
  mkdir -p "$(dirname "$GO2RTC_BIN")"
  install -m 0755 "$FOUND" "$GO2RTC_BIN"
  rm -rf "$TMPDIR_GO2RTC"
  trap - EXIT
  echo "go2rtc: $("$GO2RTC_BIN" --version 2>&1 | head -n 1)"
fi

# ---------------------------------------------------------------------------
# 5. dh-fwd (CP Plus / Dahua P2P tunnel)
# ---------------------------------------------------------------------------
say "Checking dh-fwd"
if [ -x "$DH_FWD_BIN" ]; then
  echo "dh-fwd: $DH_FWD_BIN"
else
  command -v go >/dev/null 2>&1 || die "dh-fwd binary is missing at $DH_FWD_BIN and Go is not installed to build it. Install Go 1.25+ (brew install go) and re-run, or download a dh-fwd build for your platform."
  if [ ! -f "$DH_FWD_SRC/go.mod" ]; then
    command -v git >/dev/null 2>&1 || die "git is required to fetch the dh-fwd source."
    echo "Fetching dh-fwd source (github.com/undervolter/dh-fwd)…"
    mkdir -p "$(dirname "$DH_FWD_SRC")"
    git clone --depth 1 https://github.com/undervolter/dh-fwd "$DH_FWD_SRC"
  fi
  mkdir -p "$(dirname "$DH_FWD_BIN")"
  echo "Building dh-fwd with Go…"
  (cd "$DH_FWD_SRC" && go build -o "$DH_FWD_BIN" .)
  echo "dh-fwd: $DH_FWD_BIN"
fi

# ---------------------------------------------------------------------------
# 6. Demo assets (for running the gateway without a recorder)
# ---------------------------------------------------------------------------
say "Checking demo assets"
if [ -f "$ROOT/gateway/data/demo/manifest.json" ]; then
  echo "Demo assets already generated."
else
  echo "Generating synthetic demo feeds (about 15 seconds)…"
  node scripts/generate-demo-assets.mjs
fi

# ---------------------------------------------------------------------------
# Done
# ---------------------------------------------------------------------------
cat <<EOF

Setup complete.

Next steps:
  1. Try the app with synthetic feeds:
       npm run gateway:demo
     then open the printed TV app URL in a browser, or pair the TV app.
  2. For live cameras, copy gateway/.env.example to gateway/.env, add the
     recorder login (NVR_USERNAME / NVR_PASSWORD) and start:
       npm run gateway
  3. Build the webOS package:
       npm run app:package
EOF
