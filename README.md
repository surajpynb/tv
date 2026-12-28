# InstaOn TV

Watch the building's CP Plus InstaOn cameras on an LG webOS TV (built for the LG 55UP7700 / webOS 22): a 16-camera live wall, full-screen viewing with the Magic Remote, and recorded playback. The TV app pairs with a small **gateway** that talks to the recorder; the phone app (gCMOB) keeps working for everyone else.

The gateway is built to run **in the cloud on a small Linux VPS** so nothing has to stay running on your Mac and the TV can be on any network:

```
 LG TV (InstaOn TV .ipk)             Cloud VPS (Docker, Ubuntu)                 CP Plus recorder
 ┌───────────────────────┐   HTTPS   ┌─────────────────────────────────┐  P2P    ┌───────────────────┐
 │ Live grid · Fullscreen│──────────►│ Caddy (80/443, Let's Encrypt)   │ tunnel  │ NVR · 16 channels │
 │ Playback · Settings   │           │   └─ gateway :8787 (API + app)  │◄───────►│ InstaOn ID        │
 │ token in localStorage │           │       ├─ go2rtc (HLS streams)   │  (dh-   │ 2307012965004554  │
 └───────────────────────┘           │       ├─ FFmpeg (playback/H.264)│   fwd)  └───────────────────┘
   any network / Wi-Fi               │       └─ volume: pairing, cache │
                                     └─────────────────────────────────┘
```

- The TV app only ever knows the gateway's HTTPS address and a pairing token. Camera credentials stay on the server.
- `dh-fwd` connects **outward** to the InstaOn cloud, so the VPS needs no inbound port besides 80/443 and the building needs no port forwarding.
- This repo also contains the original local/demo modes, a browser smoke test and GitHub Actions that run the tests, build the `.ipk` and publish a multi-arch container image.

## Features

- **Live wall** on launch after pairing: 4×4 (16 cameras at once), 3×3 or 2×2 layouts; Channel Up/Down pages through feeds.
- **Full-screen live view**: switch cameras with ◀ ▶ or CH ▲▼, auto-hiding controls (7 s), jump to that camera's recordings. Streams retry automatically after network or gateway hiccups.
- **Recorded playback**: pick a camera and date, list merged recording blocks, play a window as seekable HLS (pause, ±10 s, ±30 s), with a compatibility RTSP fallback when the recorder refuses clip downloads.
- **Settings**: rename cameras and assign floors on the gateway (stored server-side), choose the default grid layout, view gateway/recorder status, unpair the TV.
- **Remote-first UI**: custom spatial navigation for the Magic Remote / arrow keys, large focus rings, reduced-motion support, dark 1080p layout.
- **Demo mode**: 16 synthetic looping feeds and deterministic sample recordings so the app can be tested without a recorder or credentials.
- **Cloud-ready**: Docker image (amd64 + arm64), Caddy automatic HTTPS, pairing lock after setup, per-client rate limits behind the proxy.

## What you need

1. A **Linux VPS** with a public IPv4 address (Ubuntu 22.04/24.04 recommended; any Docker host works). No domain needed — see [Deploy to a cloud VPS](#deploy-to-a-cloud-vps-recommended).
2. The **recorder login**: the NVR's local username and password (often `admin` / device password) — **not** the InstaOn cloud password.
3. For the TV: the `.ipk` from CI or `npm run app:package` (Node.js 22+ only needed if you build it yourself), and a **Google Chrome** browser for the smoke test.

### Choosing a VPS

| Host | Suggested plan | Notes |
| --- | --- | --- |
| **Hetzner Cloud** (recommended) | CX22 (2 vCPU / 4 GB / 40 GB, ~€4/mo) or CX32 (4 vCPU / 8 GB, ~€7/mo); CAX11/CAX21 (ARM, cheaper) also work | 20 TB/month included traffic is enough for 16 substreams 24×7 in most cases. Choose the location closest to the building. |
| **Oracle Cloud Always Free** | Ampere A1 (ARM, up to 4 OCPU / 24 GB, free) | 10 TB/month free egress. Open ports 80/443 in the subnet security list + instance firewall; ARM capacity can be hard to find. |
| Any other VPS | 2+ vCPU, 2–4 GB RAM, Ubuntu | Make sure ports 80 and 443 are open in the provider's firewall / security group. |

**Bandwidth:** the TV downloads the camera substreams from the VPS. Sixteen substreams at 0.25 / 0.5 / 1 Mbps are about **1.3 / 2.6 / 5.2 TB per month** running 24×7. Recording playback adds a little on demand. If your recorder's substreams are H.264, the VPS mainly forwards bytes (low CPU); H.265 cameras use FFmpeg transcoding and benefit from 4 vCPUs.

## Deploy to a cloud VPS (recommended)

### 1. Create the server

Create an Ubuntu 22.04 or 24.04 server at your host. **Open inbound TCP 80 and 443** (and UDP 443) in the provider's firewall/security group.

Optional shortcut: paste [`deploy/cloud-init.yaml`](deploy/cloud-init.yaml) into the server's *Cloud config / user data* box when creating it. It installs Docker, clones the repo to `/opt/instaon-tv` and prepares `.env`, so you can skip step 2a.

### 2a. First-time setup over SSH (any VPS)

```bash
ssh root@<SERVER_IP>            # or ubuntu@<SERVER_IP>
git clone https://github.com/surajpynb/tv.git /opt/instaon-tv
cd /opt/instaon-tv
sudo ./scripts/cloud-up.sh
```

The script is safe to re-run. It will:

1. install Docker Engine + Compose plugin if they are missing,
2. create `.env` (mode 600), detect the server's public IP and, if `GATEWAY_DOMAIN` is empty, pick `<ip-with-dashes>.sslip.io` (for example `203-0-113-10.sslip.io`) — this resolves to the server and needs no DNS setup,
3. prompt for the recorder (NVR) password, unless `NVR_PASSWORD` is already in `.env` or passed in the environment,
4. build the all-in-one image and start `gateway` + `caddy`,
5. wait for `https://<domain>/api/health` (Caddy obtains the Let's Encrypt certificate on first launch) and print the **TV app URL** and **pairing code**.

Non-interactive example:

```bash
sudo NVR_USERNAME=admin NVR_PASSWORD='your-nvr-password' ./scripts/cloud-up.sh
```

Using your own domain instead of sslip.io: point an `A` record (e.g. `tv.example.com`) at the server's IP, then either put `GATEWAY_DOMAIN=tv.example.com` in `.env` or run:

```bash
sudo GATEWAY_DOMAIN=tv.example.com ./scripts/cloud-up.sh
```

### 2b. With the cloud-init shortcut

After the server finishes booting (about a minute), log in and run the same deploy step; it will find Docker and the checkout already in place:

```bash
ssh root@<SERVER_IP>
cd /opt/instaon-tv && sudo ./scripts/cloud-up.sh
```

### 3. Note the URL and pairing code

`cloud-up.sh` prints them at the end. You can show them again any time:

```bash
cd /opt/instaon-tv
sudo docker compose exec gateway node gateway/src/print-pair-code.js
```

### 4. Pair the TV

Install the app on the TV (see [Install on the LG TV](#install-on-the-lg-tv-webos)) and enter the `https://…` gateway URL and the 6-digit code. To make TV setup even easier, build the `.ipk` with the URL baked in (`VITE_DEFAULT_GATEWAY_URL=https://…`) so only the code has to be entered — see [Install on the LG TV](#install-on-the-lg-tv-webos).

### 5. Lock pairing once the TV is paired

New TVs can pair with the 6-digit code, so after your TV is connected, turn pairing off and restart the gateway:

```bash
cd /opt/instaon-tv
sed -i 's/^PAIRING_ENABLED=.*/PAIRING_ENABLED=false/' .env
sudo docker compose up -d
```

The paired TV keeps working (it uses its token); `POST /api/pair` now answers `403 PAIRING_DISABLED`. To pair another TV later, set `PAIRING_ENABLED=true` and `docker compose up -d` again.

### Day-to-day operations

Run these from `/opt/instaon-tv` (prefix with `sudo` if your user is not in the docker group):

```bash
docker compose logs -f gateway caddy    # follow logs
docker compose ps                       # status + health check
docker compose restart gateway          # restart the gateway
docker compose up -d --build            # apply .env changes / rebuild after editing code or .env
git pull && docker compose up -d --build   # update to the latest code
docker compose down                     # stop (data volume is kept)
```

- Gateway data (pairing code/token, camera names, `go2rtc.yaml`, playback cache, `dh-fwd` logs) lives in the Docker volume `instaon-tv_gateway-data` (mounted at `/data`). `docker compose down` keeps it; `docker compose down -v` deletes it (the TV will need to re-pair).
- The gateway container runs as a non-root user and is not published to the host; only Caddy's ports 80/443 are exposed.
- To reset pairing, remove the volume's `state.json` (or run `docker compose down -v`) and restart; all TVs must pair again.

## Install on the LG TV (webOS)

1. **Get the `.ipk`** — either download the `instaon-tv-ipk` artifact from the [GitHub Actions](../../actions/workflows/ci.yml) run, or build it:

   ```bash
   npm install
   VITE_DEFAULT_GATEWAY_URL=https://<your-gateway-domain> npm run app:package
   # → dist/com.instaon.tv_0.1.0_all.ipk
   ```

   `VITE_DEFAULT_GATEWAY_URL` is optional. When set, the setup screen is pre-filled with that address, so on the TV you only type the 6-digit pairing code. You can also trigger the CI workflow manually (**Actions → CI → Run workflow**, fill `gateway_url`) and download the artifact.

2. **Enable Developer Mode on the TV**:
   - Install **Developer Mode** from the LG Content Store, sign in with a free LG Developer account, turn Developer Mode **On**, and reboot the TV.
   - Open the Developer Mode app and make sure **Key Server** is On. Note the TV's IP address.

3. **Register the TV and install from your Mac** (same network as the TV):

   ```bash
   npm install                       # provides the ares-* CLI tools
   npx ares-setup-device             # add device "tv": TV IP, port 9922, passphrase shown in Developer Mode
   npx ares-novacom --device tv --getkey
   npx ares-install --device tv dist/com.instaon.tv_0.1.0_all.ipk
   npx ares-launch --device tv com.instaon.tv
   ```

4. Launch **InstaOn TV** from the TV launcher. On first run, confirm/enter the gateway address (if not baked in) and the 6-digit pairing code. After that the app opens straight into the live grid.

Notes:
- Developer Mode installs are tied to the Developer Mode session and may be removed when it expires; re-enable/reinstall if needed. For a permanent install for residents, submit the same `.ipk`/web app through LG's webOS TV content publishing process (LG Seller Lounge).
- Disable the TV's screensaver / energy-saving auto power-off if you want the wall to stay on for long periods.

## Pairing the TV

- **Gateway address**: the `https://…` URL from `cloud-up.sh` (or `http://<mac-ip>:8787` for a local gateway). `localhost` only works in a browser on the gateway machine itself.
- **Pairing code**: 6 digits, stored with the pairing token in `state.json` (mode 600) inside the gateway's data folder. It survives restarts. Show it with `docker compose exec gateway node gateway/src/print-pair-code.js` (or `npm run pair-code` locally).
- **Token**: a 48-character token is returned on a successful pairing and saved in the TV's `localStorage` together with the gateway URL. Camera credentials never reach the TV.
- **Rate limit**: after 8 wrong codes from one client address, pairing from that address is locked for 5 minutes (HTTP 429). Behind Caddy the gateway reads the real client address (`TRUST_PROXY=1`). Restarting the gateway clears in-memory lockouts.
- **Unpair**: **Settings → Unpair this TV** forgets the gateway on that TV only. `PAIRING_ENABLED=false` blocks new pairings but keeps already-paired TVs working.

## Connect the real recorder

On the cloud VPS everything is configured in `/opt/instaon-tv/.env` (on macOS/local gateways it is `gateway/.env`). Minimum:

```dotenv
NVR_USERNAME=admin
NVR_PASSWORD=<recorder's local login password>
```

Then rebuild/restart (`docker compose up -d` on the VPS, or `npm run gateway` locally). `TUNNEL_MODE=p2p` (default) uses `dh-fwd` to reach the recorder through the InstaOn cloud using `INSTAON_ID`; no port forwarding is needed on the building's network. If the gateway is on the same LAN as the recorder, `TUNNEL_MODE=lan` + `NVR_HOST=<recorder-ip>` connects directly.

Check **Settings → Gateway & recorder** on the TV or the gateway log. You should see the recorder model/firmware, the P2P tunnel online, the stream server online, and camera names loaded from the recorder's channel titles (overridable in Settings).

> **Verification status:** demo mode, the HTTP API, HLS playback/playlist handling and the P2P tunnel invocation are covered by automated tests. End-to-end live streaming and recorded playback against a physical recorder are still pending the recorder login, and will be verified as soon as the credentials are added.

How streams work:

- **Live**: go2rtc pulls each camera's sub stream (grid) or main stream (full-screen) over RTSP through the tunnel. `TRANSCODE_H264=auto` asks for H.264 and adds an FFmpeg H.264 fallback for H.265 cameras; the grid is video-only. The TV plays HLS through the gateway (`/api/rtc/...`).
- **Playback** (`PLAYBACK_MODE=auto`): first tries the recorder's `loadfile.cgi` HTTP download for the selected window, which FFmpeg converts into a seekable HLS event playlist cached under `/data/playback-cache/<session>` (cleaned up when idle, 15 min default). If the recorder rejects that request it falls back to `rtsp://.../cam/playback` via go2rtc — watchable, live-style, without scrubbing. Windows are clamped to `PLAYBACK_MAX_MINUTES` (120 by default).
- Inside the container only go2rtc's local ports (1984 API, 18554 RTSP, 18555 WebRTC) and the gateway (8787) are used; all listen on loopback/internal networks.

## GitHub Actions (online builds)

`.github/workflows/ci.yml` runs on every push/PR to `main`:

| Job | What it does |
| --- | --- |
| `test` | `npm ci`, 49 gateway tests, TypeScript typecheck, generates demo feeds, runs the browser smoke test in headless Chrome, builds the `.ipk` (uploaded as artifact **instaon-tv-ipk**) |
| `docker` | Builds the container image for **linux/amd64 + linux/arm64** and pushes it to `ghcr.io/surajpynb/tv` (`latest` on `main`, `sha-…`, and version tags) — skipped for PRs |
| `release` | On a `v*` tag, attaches the built `.ipk` to a GitHub Release |

To build an `.ipk` with your cloud URL baked in without touching your Mac:

1. On GitHub open **Actions → CI → Run workflow**, enter `gateway_url` (for example `https://203-0-113-10.sslip.io`), run it.
2. Download the **instaon-tv-ipk** artifact when the run finishes (or `gh run download <run-id> -n instaon-tv-ipk`).

To cut a release with the current version: `git tag v0.1.0 && git push origin v0.1.0`.

## Local development and demo mode

Everything runs on macOS or Linux without a recorder using synthetic feeds:

```bash
npm install
npm run setup            # checks FFmpeg, fetches go2rtc + dh-fwd, generates demo feeds
npm run gateway:demo     # gateway on 0.0.0.0:8787 with 16 synthetic feeds
```

Open the printed URL (`http://localhost:8787`) in Chrome and pair with the printed 6-digit code. In demo mode every camera plays a looping 960×540 test feed labelled "SYNTHETIC DEMO SIGNAL" (the UI adds camera name/floor), and recordings exist for the last 7 days, seekable and capped at 5 minutes.

To exercise the same app against a local live gateway (needs `gateway/.env`): `cp gateway/.env.example gateway/.env`, fill it in and run `npm run gateway`.

```bash
npm test                 # 49 gateway tests (builds the app + demo feeds if needed)
npm run check            # tests + typecheck + app build
npm run test:smoke       # build + throwaway demo gateway + headless Chrome end-to-end test
npm run app:dev          # Vite dev server on http://127.0.0.1:5173 (expects a gateway on :8787)
npm run app:package      # builds dist/com.instaon.tv_0.1.0_all.ipk
```

`npm run test:smoke` starts its own demo gateway on a random port with a temporary data folder, so it never touches `gateway/data`. It covers pairing (including a wrong code), 16/16 live tiles, layout changes and paging, full-screen controls/auto-hide, playback browsing and seek/pause/resume, renaming a camera, layout preference, unpair, and re-pair. Screenshots go to `build/smoke-shots` (`NO_SHOTS=1` disables them; `HEADFUL=1` shows the browser; `GATEWAY_URL=…` reuses a running demo gateway). The TV app builds for Chromium 79.

### Run at home on a Mac (optional)

If you ever prefer a local gateway instead of the cloud, the original macOS LaunchAgent scripts are still included:

```bash
npm run service:install     # builds the app, installs ~/Library/LaunchAgents/com.instaon.tv-gateway.plist, starts it
npm run service:uninstall   # removes the agent (gateway/data is kept)
```

The service runs `node gateway/src/index.js` from `gateway/.env`, restarts on crashes, and logs to `gateway/data/gateway.log`. The Mac must stay awake and reachable on port 8787. The cloud setup above does not use any of this.

## Remote controls

| Screen | Controls |
| --- | --- |
| Pairing | Arrows move, OK selects/activates, digits type the code; click the URL field to open the TV's on-screen keyboard if you need to edit it; Back blurs the field |
| Live grid | Arrows move between tiles, **OK** opens the focused camera full-screen, **CH ▲/▼** changes page (when paged / 2×2); layout buttons switch 4 / 9 / 16 view densities |
| Fullscreen live | With controls hidden: **◀ ▶** or **CH ▲/▼** switch camera, **OK** shows controls. With controls visible: arrows/OK operate Prev / Playback / Next. Controls hide after 7 s |
| Playback browser | Arrows navigate dates, camera list and recording rows; OK opens a recording; date arrows load the previous/next day |
| Playback player | **OK / Play–Pause** toggles playback, **◀ / ▶** seek ∓10 s, **Rewind / Fast-forward** seek ∓30 s, **Back** ends the session |
| Settings | Arrows/OK edit camera names and floors in a modal, pick the default grid layout, unpair; Back returns to Live |

Mouse/pointer clicks also work in a desktop browser. Keyboard equivalents: arrows, Enter, Escape (Back), ChannelUp/ChannelDown, media keys.

## Configuration reference

**Cloud (Docker Compose):** `/opt/instaon-tv/.env` (see `.env.example`). **Local gateway:** `gateway/.env` (see `gateway/.env.example`). Environment variables passed directly always win over the file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GATEWAY_DOMAIN` | auto (`<ip>.sslip.io`) | Public HTTPS hostname for Caddy (cloud `.env` only) |
| `GATEWAY_IMAGE` | `instaon-tv-gateway:latest` | Optional prebuilt image name, e.g. `ghcr.io/surajpynb/tv:latest` |
| `GATEWAY_HOST` / `GATEWAY_PORT` | `0.0.0.0` / `8787` | Gateway listen address (internal in Docker) |
| `GATEWAY_NAME` | `InstaOn TV Gateway` | Name shown on the TV |
| `INSTAON_ID` | `2307012965004554` | Recorder serial / P2P id |
| `CHANNELS` | `16` | Number of cameras (1–64) |
| `NVR_USERNAME` / `NVR_PASSWORD` | `admin` / empty | Recorder login (required for live mode) |
| `TUNNEL_MODE` | `p2p` | `p2p` via InstaOn cloud, or `lan` direct |
| `NVR_HOST`, `NVR_HTTP_PORT`, `NVR_RTSP_PORT`, `NVR_DVR_PORT` | empty, `80`, `554`, `37777` | Recorder address/ports |
| `TRANSCODE_H264` | `auto` | `auto` (native + FFmpeg H.264 fallback) or `off` |
| `TRANSCODE_HARDWARE` | `0` | `1` adds `#hardware` (VideoToolbox etc.) to the FFmpeg fallback |
| `SUB_STREAM_TYPE` / `MAIN_STREAM_TYPE` | `1` / `0` | RTSP subtype used for grid / full-screen |
| `PLAYBACK_MODE` | `auto` | `auto` (loadfile → RTSP fallback), `loadfile`, `rtsp`, or `off` |
| `PLAYBACK_MAX_MINUTES` | `120` | Upper bound for a playback session (5–360) |
| `PLAYBACK_SEGMENT_SECONDS` | `4` | HLS segment length for transcoded clips |
| `PLAYBACK_HW_ENCODER` | empty | FFmpeg encoder override, e.g. `h264_nvenc` |
| `PAIRING_CODE` / `GATEWAY_TOKEN` | generated | Optional fixed pairing credentials |
| `PAIRING_ENABLED` | `true` | `false` rejects new pairings (`403 PAIRING_DISABLED`) |
| `PUBLIC_URL` | empty | Public URL printed in the banner and `print-pair-code.js` (set by Compose) |
| `TRUST_PROXY` | `0` | `1` uses the right-most `X-Forwarded-For` address for rate limits (set by Compose) |
| `TZ` | `Asia/Kolkata` (Compose) | Container timezone; keep it aligned with the recorder's clock and the TV |
| `DATA_DIR` | `gateway/data` (`/data` in Docker) | State, overrides, cache |
| `DEMO` / `--demo` | off | Synthetic feeds instead of the recorder |

Runtime files (in `gateway/data/` locally, `/data` in the container): `state.json` (pairing code/token), `cameras.json` (name/floor overrides), `go2rtc.yaml` (generated, mode 600, contains credentials), `playback-cache/`, `demo/`.

## Project layout

```
app/                     TV web app (Vite + TypeScript + hls.js)
  src/screens/           boot, setup (pairing), live, playback, settings
  src/                   app controller, API client, HLS wrapper, remote/spatial nav, UI helpers
gateway/                 Node.js gateway (ESM, no runtime dependencies)
  src/                   index (HTTP + routes), config, store, auth, digest, nvr (Dahua CGI),
                         tunnel (dh-fwd), go2rtc, playback, demo, util, print-pair-code
  test/                  node:test unit + HTTP integration tests
  .env.example           local gateway configuration template
deploy/
  Caddyfile              HTTPS reverse proxy config
  cloud-init.yaml        optional VPS user-data bootstrap
scripts/                 cloud-up.sh, setup.sh, smoke-test.sh, package-app.sh, generate-*,
                         browser-smoke.mjs, macOS service scripts
.github/workflows/ci.yml tests, smoke test, .ipk artifact, multi-arch image, releases
Dockerfile               all-in-one image (app + gateway + go2rtc + dh-fwd + FFmpeg)
docker-compose.yml       gateway + Caddy with persistent volumes
.env.example             cloud / Docker settings template
```

## Troubleshooting

- **`cloud-up.sh` says the HTTPS health check failed**: run `sudo docker compose logs --tail 50 caddy gateway`. Usually it is one of: ports 80/443 blocked by the provider's cloud firewall/security group (Hetzner firewalls are off unless you add one; Oracle needs ingress rules for 80/443 and no host firewall blocking them), DNS for a custom domain not pointing at the server, or port 80/443 already used by another web server (stop nginx/apache). Caddy keeps retrying Let's Encrypt in the background.
- **TV can't connect / loads nothing**: open `https://<domain>/api/health` on a phone using mobile data; it should return `{"ok":true,...}` with a valid certificate. The TV must have internet access; corporate/guest Wi-Fi with captive portals or blocking of Let's Encrypt hosts can interfere. Re-check the URL entered on the TV (must start with `https://`).
- **Pairing code errors**: show the current code with `docker compose exec gateway node gateway/src/print-pair-code.js`. After 8 wrong codes the client is locked out for 5 minutes; `docker compose restart gateway` clears it.
- **Live tiles show an error or keep retrying**: check `docker compose logs -f gateway` and **Settings → Gateway & recorder** on the TV. The usual causes are a wrong `NVR_PASSWORD`, the recorder offline, or the InstaOn ID not matching. In demo mode tiles should always play; if not, regenerate demo assets (`node scripts/generate-demo-assets.mjs`).
- **No recordings**: the recorder must have footage for that date; confirm its clock/HDD. If `loadfile.cgi` is unsupported by the recorder, playback falls back to RTSP (or set `PLAYBACK_MODE=rtsp`), which plays but cannot scrub.
- **Container restarts or high CPU**: check `docker compose logs gateway` and `docker stats`. H.265 cameras need software transcoding; try `TRANSCODE_H264=off` if all cameras are H.264, use a 4-vCPU plan, or reduce the grid density.
- **`ares-install` fails**: TV must be in Developer Mode with Key Server on; `ares-setup-device` needs the TV's current IP and the passphrase shown in the Developer Mode app; run `ares-novacom --device tv --getkey` first. Only one Developer Mode session is active per TV.
- **`docker compose` permission denied**: use `sudo docker compose …` or add your user to the `docker` group (`sudo usermod -aG docker $USER`, then log in again).

## Security notes

- The gateway is designed for a small trusted group over HTTPS. The only unauthenticated endpoints are `/api/health` and `POST /api/pair`; everything else requires the 48-character pairing token. Once your TV is paired, set `PAIRING_ENABLED=false`.
- Pairing is rate-limited per client address (8 attempts / 5 min lockout). Caddy provides HTTPS (HSTS) and is the only public service; the gateway container itself is not reachable from outside the Docker network.
- Camera credentials never leave the server: `go2rtc.yaml`, `.env` and playback clips stay on the server (Docker volume), and the TV stores only the gateway URL and pairing token.
- `.env`, `gateway/.env`, `gateway/data/` and `*.log` are git-ignored. Do not commit real credentials.
- `TRUST_PROXY=1` should only be used when the gateway is behind a reverse proxy you control (it is set automatically in `docker-compose.yml`).
- Keep the VPS OS and Docker images updated (`sudo apt update && sudo apt upgrade`, `docker compose pull && docker compose up -d`).
