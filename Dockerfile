# InstaOn TV Gateway — all-in-one image: TV app + gateway + go2rtc + dh-fwd + FFmpeg.
# Builds for linux/amd64 and linux/arm64 (Hetzner, Oracle Ampere, any VPS).

ARG NODE_VERSION=22
ARG GO2RTC_VERSION=1.11.0
ARG DH_FWD_VERSION=0.2.1

# ---------------------------------------------------------------------------
# 1. Build the TV web app (Vite -> app/dist)
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS app-build
WORKDIR /src
# Only the app workspace dependencies are needed for the Vite build.
COPY package.json package-lock.json ./
COPY app/package.json ./app/package.json
RUN npm ci --workspace app --ignore-scripts --no-audit --no-fund
COPY app/ ./app/
RUN npm --workspace app run build

# ---------------------------------------------------------------------------
# 2. Runtime
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ARG TARGETARCH
ARG GO2RTC_VERSION
ARG DH_FWD_VERSION

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl ffmpeg tini; \
    rm -rf /var/lib/apt/lists/*; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in \
      amd64) go2rtc_arch=amd64; dh_arch=x64 ;; \
      arm64) go2rtc_arch=arm64; dh_arch=arm64 ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 -o /usr/local/bin/go2rtc \
      "https://github.com/AlexxIT/go2rtc/releases/download/v${GO2RTC_VERSION}/go2rtc_linux_${go2rtc_arch}"; \
    curl -fsSL --retry 3 -o /usr/local/bin/dh-fwd \
      "https://github.com/undervolter/dh-fwd/releases/download/v${DH_FWD_VERSION}/dh-fwd_linux_${dh_arch}"; \
    chmod 0755 /usr/local/bin/go2rtc /usr/local/bin/dh-fwd; \
    test -s /usr/local/bin/go2rtc; \
    test -s /usr/local/bin/dh-fwd; \
    ffmpeg -version | head -n 1

WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/data \
    GATEWAY_HOST=0.0.0.0 \
    GATEWAY_PORT=8787 \
    GO2RTC_BIN=/usr/local/bin/go2rtc \
    DH_FWD_BIN=/usr/local/bin/dh-fwd

COPY --chown=node:node package.json ./
COPY --chown=node:node gateway/ ./gateway/
COPY --from=app-build --chown=node:node /src/app/dist ./app/dist

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8787/api/health || exit 1

ENTRYPOINT ["tini", "--"]
CMD ["node", "gateway/src/index.js"]
