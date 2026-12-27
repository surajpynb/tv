#!/usr/bin/env bash
# Deploy the InstaOn TV Gateway on a Linux server (VPS) with Docker.
#
# Installs Docker if needed, builds the all-in-one gateway image, starts the
# gateway and a Caddy HTTPS reverse proxy, and waits until
# https://<GATEWAY_DOMAIN>/api/health answers.
#
#   sudo ./scripts/cloud-up.sh
#   NVR_USERNAME=admin NVR_PASSWORD='...' GATEWAY_DOMAIN=tv.example.com ./scripts/cloud-up.sh
#
# With no GATEWAY_DOMAIN it uses <public-ip-with-dashes>.sslip.io, for example
# 203-0-113-10.sslip.io, which resolves to this server and gets a free Let's
# Encrypt certificate — no domain or DNS setup needed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

say() { printf '\n==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Linux" ] || die "This script deploys to a Linux server (VPS). On macOS use 'npm run gateway' or 'npm run gateway:demo'."
[ -f docker-compose.yml ] || die "Run this from the repository checkout."
command -v curl >/dev/null 2>&1 || die "curl is required (install it with: apt-get install -y curl)."

if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
else
  command -v sudo >/dev/null 2>&1 || die "Run this as root or install sudo."
  SUDO="sudo"
fi

# ---------------------------------------------------------------------------
# .env helpers
# ---------------------------------------------------------------------------
# Quote a value for .env when it contains characters that need quoting.
env_quote() {
  local v="$1"
  if [[ "$v" =~ [[:space:]#\"\'\\\$] ]]; then
    v="${v//\\/\\\\}"
    v="${v//\"/\\\"}"
    printf '"%s"' "$v"
  else
    printf '%s' "$v"
  fi
}

# Print the raw value of a key from .env (unquoted), or nothing.
env_get() {
  local key="$1" line
  line="$(grep -E "^[[:space:]]*${key}=" .env 2>/dev/null | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%$'\r'}"
  if [[ "$line" == \"*\" && ${#line} -ge 2 ]]; then
    line="${line:1:${#line}-2}"
    line="${line//\\\"/\"}"
    line="${line//\\\\/\\}"
  elif [[ "$line" == \'*\' && ${#line} -ge 2 ]]; then
    line="${line:1:${#line}-2}"
  fi
  printf '%s' "$line"
}

# Set KEY=VALUE in .env, preserving every other line.
env_set() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp .env.XXXXXX)"
  ENV_SET_VAL="$(env_quote "$value")" awk -v key="$key" '
    BEGIN { val = ENVIRON["ENV_SET_VAL"]; done = 0 }
    {
      line = $0
      sub(/\r$/, "", line)
      if (index(line, key "=") == 1) {
        if (!done) { print key "=" val; done = 1 }
        next
      }
      print
    }
    END { if (!done) print key "=" val }
  ' .env >"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" .env
}

public_ip() {
  local url ip
  for url in https://api.ipify.org https://ipv4.icanhazip.com https://ifconfig.me/ip; do
    ip="$(curl -4 -fsS --max-time 8 "$url" 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
      printf '%s' "$ip"
      return 0
    fi
  done
  return 1
}

# ---------------------------------------------------------------------------
# 1. .env / settings
# ---------------------------------------------------------------------------
if [ ! -f .env ]; then
  [ -f .env.example ] || die ".env.example is missing."
  cp .env.example .env
  chmod 600 .env
  say "Created .env from .env.example"
fi
chmod 600 .env

# Values passed on the command line / environment override .env.
for key in GATEWAY_DOMAIN NVR_USERNAME NVR_PASSWORD INSTAON_ID CHANNELS TUNNEL_MODE NVR_HOST; do
  if [ -n "${!key:-}" ]; then
    env_set "$key" "${!key}"
  fi
done

IP="$(public_ip || true)"
[ -n "$IP" ] && echo "Server public IP: $IP"

# Normalise GATEWAY_DOMAIN (hostname only).
DOMAIN="$(env_get GATEWAY_DOMAIN)"
DOMAIN="${DOMAIN#http://}"
DOMAIN="${DOMAIN#https://}"
DOMAIN="${DOMAIN%%/*}"
DOMAIN="${DOMAIN,,}"
if ! [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
  DOMAIN=""
fi
if [ -z "$DOMAIN" ]; then
  [ -n "$IP" ] || die "Could not detect the public IPv4 address. Set GATEWAY_DOMAIN in .env or pass GATEWAY_DOMAIN=your.hostname and re-run."
  DOMAIN="${IP//./-}.sslip.io"
  say "No domain configured — using $DOMAIN (sslip.io resolves to $IP)"
fi
env_set GATEWAY_DOMAIN "$DOMAIN"
if [ -n "$IP" ]; then
  RESOLVED="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1{print $1}' || true)"
  if [ -n "$RESOLVED" ] && [ "$RESOLVED" != "$IP" ]; then
    warn "DNS for $DOMAIN points to $RESOLVED, but this server is $IP. HTTPS certificate issuance will fail until DNS points here."
  fi
fi

# Recorder login: prompt once when interactive; otherwise require NVR_PASSWORD.
NVR_PASSWORD_VAL="$(env_get NVR_PASSWORD)"
if [ -z "$NVR_PASSWORD_VAL" ] || [ "$NVR_PASSWORD_VAL" = "CHANGE_ME" ]; then
  if [ -t 0 ]; then
    printf 'Recorder (NVR) password for user "%s" (input hidden): ' "$(env_get NVR_USERNAME)"
    IFS= read -r -s NVR_PASSWORD_VAL || true
    printf '\n'
    [ -n "$NVR_PASSWORD_VAL" ] || die "No password entered. Set NVR_PASSWORD in .env and re-run."
    env_set NVR_PASSWORD "$NVR_PASSWORD_VAL"
  else
    die "NVR_PASSWORD is not set in .env. Add the recorder's local login password to .env and re-run (or pass NVR_PASSWORD=... to this script)."
  fi
fi

# ---------------------------------------------------------------------------
# 2. Docker
# ---------------------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
  say "Installing Docker Engine"
  curl -fsSL https://get.docker.com | $SUDO sh
fi

if [ "$(id -u)" -eq 0 ]; then
  DOCKER="docker"
elif docker info >/dev/null 2>&1; then
  DOCKER="docker"
else
  DOCKER="$SUDO docker"
fi

if ! $DOCKER info >/dev/null 2>&1; then
  say "Starting the Docker daemon"
  $SUDO systemctl enable --now docker >/dev/null 2>&1 || $SUDO service docker start >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do
    $DOCKER info >/dev/null 2>&1 && break
    sleep 1
  done
  $DOCKER info >/dev/null 2>&1 || die "Docker daemon is not running. Start it (systemctl start docker) and re-run."
fi

if ! $DOCKER compose version >/dev/null 2>&1; then
  say "Installing the Docker Compose plugin"
  if command -v apt-get >/dev/null 2>&1; then
    $SUDO apt-get update -qq
    $SUDO apt-get install -y -qq docker-compose-plugin
  fi
  $DOCKER compose version >/dev/null 2>&1 || die "Docker Compose v2 ('docker compose') is required."
fi

# Open the web ports if the host firewall (ufw) is enabled.
if command -v ufw >/dev/null 2>&1; then
  if $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then
    $SUDO ufw allow 80/tcp >/dev/null 2>&1 || true
    $SUDO ufw allow 443/tcp >/dev/null 2>&1 || true
    $SUDO ufw allow 443/udp >/dev/null 2>&1 || true
    echo "ufw: allowed ports 80 and 443."
  fi
fi

# ---------------------------------------------------------------------------
# 3. Build, start and verify
# ---------------------------------------------------------------------------
say "Building and starting the gateway + HTTPS proxy (first build takes a few minutes)"
$DOCKER compose up -d --build

say "Waiting for https://$DOMAIN/api/health (first launch requests the HTTPS certificate)"
HEALTH_OK=0
for _ in $(seq 1 90); do
  if curl -fsS --max-time 5 "https://$DOMAIN/api/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 2
done

if [ "$HEALTH_OK" != "1" ]; then
  warn "The HTTPS health check did not pass within 3 minutes. Recent logs:"
  $DOCKER compose logs --tail 25 caddy gateway || true
  die "Not reachable at https://$DOMAIN — check the logs above. Common causes: ports 80/443 blocked by the provider's cloud firewall, or DNS for $DOMAIN not pointing to $IP."
fi

echo
$DOCKER compose exec -T gateway node gateway/src/print-pair-code.js || true

cat <<EOF

Deployment is live.

  TV app URL : https://$DOMAIN
  Pairing    : $DOCKER compose exec gateway node gateway/src/print-pair-code.js
  Logs       : $DOCKER compose logs -f gateway caddy
  Restart    : $DOCKER compose up -d --build     (after editing .env)
  Stop       : $DOCKER compose down

Next: install dist/com.instaon.tv_*.ipk on the TV (see README), enter the URL
above and the 6-digit pairing code on the TV, then set PAIRING_ENABLED=false
in .env and run '$DOCKER compose up -d' once the TV is paired.
EOF
