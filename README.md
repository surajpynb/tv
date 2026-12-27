# InstaOn TV

Watch the building's CP Plus InstaOn cameras on an LG webOS TV (built for the LG 55UP7700 / webOS 22): a 16-camera live wall, full-screen viewing with Magic Remote, and recorded playback. The TV app pairs with a small **gateway** that runs on a Mac (or an always-on Linux box) and talks to the recorder; the phone app (gCMOB) keeps working for everyone else.

```
 LG TV (InstaOn TV app, .ipk or browser)         Mac / always-on gateway
 ┌───────────────────────────────────────┐      ┌────────────────────────────────────────────┐
 │  Live grid · Fullscreen · Playback    │      │  gateway (Node.js, HTTP :8787)             │
 │  Settings · pairing token in storage  │◄────►│   ├─ serves the TV app + /api/*            │
 └───────────────────────────────────────┘ LAN  │   ├─ go2rtc (127.0.0.1:1984) ── HLS proxy  │
        no camera credentials on the TV          │   ├─ FFmpeg (playback clips / H.264)       │
                                                 │   └─ dh-fwd P2P tunnel (or direct LAN)     │
                                                 └──────────────────┬─────────────────────────┘
                                                                    │ InstaOn cloud (P2P) / LAN
                                                                    ▼
                                                   CP Plus recorder (CP-UNR-216F1-V3)
                                                   InstaOn ID 2307012965004554 · 16 channels
```

## Features

- **Live wall** on launch after pairing: 4×4 (16 cameras at once), 3×3 or 2×2 layouts, plus a 4 / 9 / 16-camera view density selector; Channel Up/Down pages through feeds.
- **Full-screen live view**: switch cameras with ◀ ▶ or CH ▲▼, auto-hiding controls (7 s), jump to that camera's recordings. Streams retry automatically after network or gateway hiccups.
- **Recorded playback**: pick a camera and date, list merged recording blocks, play a window as seekable HLS (pause, ±10 s, ±30 s), with a compatibility RTSP fallback when the recorder refuses clip downloads.
- **Settings**: rename cameras and assign floors on the gateway (overrides recorder titles or demo names), choose the default grid layout, view gateway/recorder status, unpair the TV.
- **Remote-first UI**: custom spatial navigation for the Magic Remote / arrow keys, large focus rings, reduced-motion support, dark 1080p layout.
- **Demo mode**: 16 synthetic looping feeds and deterministic sample recordings so the whole app can be tested without a recorder or credentials.

## Requirements

- macOS (Apple Silicon or Intel) or Linux for the gateway; Node.js 20+.
- FFmpeg (streams/playback), `go2rtc` and `dh-fwd` binaries in `third_party/` (`npm run setup` fetches/builds them if missing; Go 1.25+ is only needed if `dh-fwd` has to be rebuilt).
- A recorder login: the NVR's local/web username and password (often `admin`) — **not** the InstaOn cloud password. This is needed before real cameras can be tested.
- For the `.ipk` and browser smoke test: Google Chrome on the Mac, and the webOS CLI (`ares-*`, bundled with the dev dependencies).

## Quick start (demo mode)

```bash
npm install
npm run setup        # deps, FFmpeg check, third-party binaries, demo assets
npm run gateway:demo # gateway on 0.0.0.0:8787 with 16 synthetic feeds
```

The terminal prints the TV app URL (for example `http://192.168.29.153:8787`) and a 6-digit **pairing code**. Open the TV app URL in a browser (or on the TV) and pair — see below. In demo mode:

- every camera plays a generated 15 fps test feed (labelled "Synthetic demo signal" in the video; the UI adds the camera name and floor),
- recordings exist for the last 7 days for each camera; clips are seekable and capped at 5 minutes,
- renaming cameras in Settings works and persists in `gateway/data/cameras.json`.

Demo assets can be regenerated at any time with `node scripts/generate-demo-assets.mjs`.

## Pairing a TV (or browser)

1. Open the TV app. On first run it shows the **Pair this TV** screen.
2. **Gateway address**: when the app is served by the gateway (browser at `http://<gateway>:8787`, or the packaged TV app showing its address hint), confirm/enter `http://<gateway-ip>:8787`. On the TV, enter the LAN address printed by the gateway; `localhost` only works in a browser on the gateway machine itself.
3. **Pairing code**: type the 6 digits printed in the gateway terminal or via `npm run pair-code`. Navigate the on-screen keypad (or use the number keys on a keyboard) and press **Connect**.
4. On success the TV stores the gateway URL and a 48-character pairing token in `localStorage` and opens the live grid. From then on the app auto-connects and goes straight to viewing.

Pairing details:

- The pairing code and token live in `gateway/data/state.json` (permissions `0600`) and survive restarts. `PAIRING_CODE` / `GATEWAY_TOKEN` in `gateway/.env` override them.
- Multiple TVs can pair with the same code; each receives the same gateway token. Use **Settings → Unpair this TV** to forget the gateway on that TV only.
- After 8 wrong code attempts from one address, pairing is locked for 5 minutes (HTTP 429). Restarting the gateway clears the in-memory lockout.
- To force new pairing, stop the gateway, delete `gateway/data/state.json`, and start it again (all TVs must re-pair).

## Connect the real recorder

```bash
cp gateway/.env.example gateway/.env
# edit gateway/.env and set at least:
#   NVR_USERNAME=admin
#   NVR_PASSWORD=<recorder login password>
npm run gateway        # live mode (not --demo)
```

Checklist:

- `TUNNEL_MODE=p2p` (default) reaches the recorder through the InstaOn cloud using `dh-fwd` and `INSTAON_ID`. No port forwarding is needed; it works away from home as long as the Mac has internet.
- If the Mac and recorder are on the same network, `TUNNEL_MODE=lan` with `NVR_HOST=<recorder IP>` connects directly (set `NVR_HTTP_PORT` / `NVR_RTSP_PORT` if non-standard).
- Watch the gateway log or **Settings → Gateway & recorder** on the TV. On success you should see the recorder model/firmware, the P2P tunnel online and the stream server online; camera names come from the recorder's channel titles unless overridden on the gateway.
- Real-camera streaming, playback and the P2P tunnel are implemented and unit-tested, but end-to-end verification against the physical recorder is still pending the recorder login.

Stream/playback behaviour:

- **Live**: go2rtc pulls each camera's sub stream (video-only for the grid) or main stream (full-screen) over RTSP through the tunnel. `TRANSCODE_H264=auto` asks go2rtc for H.264 and adds an FFmpeg H.264 fallback for H.265 cameras.
- **Playback** (`PLAYBACK_MODE=auto`): first tries the recorder's `loadfile.cgi` HTTP download for the selected window; FFmpeg converts it into an HLS event playlist cached under `gateway/data/playback-cache/<session>` (cleaned up after sessions expire, default 15 minutes idle). If the recorder rejects that request, the gateway falls back to `rtsp://.../cam/playback` via go2rtc — watchable but live-style, without scrubbing. Windows longer than `PLAYBACK_MAX_MINUTES` (default 120) are clamped.
- Outbound ports used by `dh-fwd` are managed automatically; locally go2rtc listens only on loopback (`1984` API, `18554` RTSP, `18555` WebRTC) and the gateway on `8787`.

## Install on the LG TV (webOS)

1. Build the package:

   ```bash
   npm run app:package
   # → dist/com.instaon.tv_0.1.0_all.ipk
   ```

2. Enable Developer Mode on the TV:
   - Install **Developer Mode** from the LG Content Store, sign in with an LG Developer account, turn Developer Mode **On**, reboot the TV.
   - Open the Developer Mode app → **Key Server** must be On; note the TV's IP address.

3. Register the TV and install from the Mac (same network):

   ```bash
   npx ares-setup-device            # add device "tv": IP from step 2, port 9922, passphrase from Developer Mode
   npx ares-novacom --device tv --getkey
   npx ares-install --device tv dist/com.instaon.tv_0.1.0_all.ipk
   npx ares-launch --device tv com.instaon.tv
   ```

4. Launch **InstaOn TV** from the TV launcher and pair it with the gateway address (`http://<mac-ip>:8787`) and 6-digit code. The launcher icon and splash screen are generated from `scripts/generate-webos-assets.mjs`; app id is `com.instaon.tv`.

Note: apps installed via Developer Mode are tied to that mode and may be removed when the Developer Mode session expires. For a permanent 24×7 install and distribution to residents, the same `.ipk`/web app has to be submitted through LG's webOS TV content publishing process (LG Seller Lounge). Also check the TV's screen-saver / energy-saving settings so they do not interrupt the live wall during long viewing sessions.

## Run 24×7 on the Mac

```bash
npm run service:install     # builds the app, installs and starts the LaunchAgent
```

- Label `com.instaon.tv-gateway`; plist `~/Library/LaunchAgents/com.instaon.tv-gateway.plist`; starts at login and restarts on crashes; logs to `gateway/data/gateway.log`.
- The service runs `node gateway/src/index.js` (live mode, reads `gateway/.env`). After editing `.env`, restart with `launchctl kickstart -k gui/$(id -u)/com.instaon.tv-gateway` (or `npm run service:install` again).
- `npm run service:uninstall` stops and removes the agent; `gateway/data` is kept.
- Make sure the Mac does not sleep: e.g. System Settings → Energy/Battery → "Prevent automatic sleeping when the display is off" (or `caffeinate`), and keep it on power with Wi-Fi/Ethernet connected. The TV just needs to reach the Mac's LAN IP on port 8787.
- On Linux, run the same `node gateway/src/index.js` under systemd or `pm2`; the gateway has no macOS-only dependencies. (`npm run service:install` is macOS-only.)

## Remote controls

| Screen | Controls |
| --- | --- |
| Pairing | Arrows move, OK selects/activates, digits type the code; Back in the address field blurs it |
| Live grid | Arrows move between tiles, **OK** opens the focused camera full-screen, **CH ▲/▼** changes page (in 2×2 / when paged); layout buttons switch 4 / 9 / 16 view densities |
| Fullscreen live | With controls hidden: **◀ ▶** switch camera, **CH ▲/▼** switch camera, **OK/▲/▼** show controls. With controls visible: arrows/OK operate the buttons (Prev, Playback, Next). Controls hide after 7 s of inactivity. **Back** returns to the grid |
| Playback browser | Arrows navigate dates, camera list and recording rows; OK opens a recording; date arrows load the previous/next day |
| Playback player | **OK / Play–Pause** toggles playback, **◀ / ▶** seek ∓10 s, **Rewind / Fast-forward** seek ∓30 s, **Back** ends the session and returns to recordings |
| Settings | Arrows/OK edit camera names and floors in a modal dialog, pick the default grid layout, or unpair; Back returns to Live |

The app also responds to mouse/pointer clicks, which is convenient for testing in a desktop browser. Keyboard: arrows, Enter, Escape (= Back), ChannelUp/ChannelDown keys, media keys.

## Configuration reference

`gateway/.env` (see `gateway/.env.example`); environment variables override the file, CLI flags override both.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GATEWAY_HOST` / `GATEWAY_PORT` | `0.0.0.0` / `8787` | Where the gateway (app + API) listens |
| `GATEWAY_NAME` | `InstaOn TV Gateway` | Name shown on the TV |
| `INSTAON_ID` | `2307012965004554` | Recorder serial / P2P id |
| `CHANNELS` | `16` | Number of cameras (1–64) |
| `NVR_USERNAME` / `NVR_PASSWORD` | `admin` / empty | Recorder login (required for live mode) |
| `TUNNEL_MODE` | `p2p` | `p2p` via InstaOn cloud, or `lan` direct |
| `NVR_HOST`, `NVR_HTTP_PORT`, `NVR_RTSP_PORT`, `NVR_DVR_PORT` | empty, `80`, `554`, `37777` | Recorder address/ports (LAN mode / custom ports) |
| `TRANSCODE_H264` | `auto` | `auto` (native + FFmpeg H.264 fallback) or `off` |
| `TRANSCODE_HARDWARE` | `0` | `1` adds `#hardware` (VideoToolbox etc.) to the FFmpeg source |
| `SUB_STREAM_TYPE` / `MAIN_STREAM_TYPE` | `1` / `0` | RTSP subtype used for grid / full-screen |
| `PLAYBACK_MODE` | `auto` | `auto` (loadfile → RTSP fallback), `loadfile`, `rtsp`, or `off` |
| `PLAYBACK_MAX_MINUTES` | `120` | Upper bound for a playback session (5–360) |
| `PLAYBACK_SEGMENT_SECONDS` | `4` | HLS segment length for transcoded clips |
| `PAIRING_CODE` / `GATEWAY_TOKEN` | generated | Fixed pairing credentials (optional) |
| `DATA_DIR` | `gateway/data` | State, overrides, cache, demo assets |
| `DEMO` / `--demo` | off | Synthetic feeds instead of the recorder |

Runtime files in `gateway/data/`: `state.json` (pairing code/token), `cameras.json` (name/floor overrides), `go2rtc.yaml` (generated, `0600`, contains credentials), `playback-cache/`, `demo/`.

## Project layout

```
app/                     TV web app (Vite + TypeScript + hls.js)
  src/screens/           boot, setup (pairing), live, playback, settings
  src/                   app controller, API client, HLS wrapper, remote/spatial nav, UI helpers
gateway/                 Node.js gateway (ESM, no runtime dependencies)
  src/                   index (HTTP + routes), config, store, auth, digest, nvr (Dahua CGI),
                         tunnel (dh-fwd), go2rtc, playback, demo, util
  test/                  node:test unit + HTTP integration tests
  .env.example           configuration template
scripts/                 setup, smoke-test, package-app, generate-webos-assets,
                         generate-demo-assets, browser-smoke, macOS service scripts
third_party/             local binaries/sources (git-ignored; populated by npm run setup)
```

## Development and testing

```bash
npm test                    # 46 gateway unit + HTTP integration tests (demo gateway)
npm run app:dev             # Vite dev server at http://127.0.0.1:5173 (expects gateway on :8787)
npm run check               # tests + TypeScript typecheck + app build
npm run test:smoke          # build + throwaway demo gateway + headless Chrome end-to-end test
npm run app:package         # .ipk in dist/
```

`npm run test:smoke` starts its own demo gateway on a free port with a temporary data folder, so it does not modify `gateway/data`. It walks through pairing, 16/16 live playback, layout switch and paging, full-screen controls and auto-hide, playback browsing and VOD seeking, settings rename, layout preference, unpair, and re-pair (including a wrong-code error). Screenshots land in `build/smoke-shots`. To drive an already running demo gateway instead: `GATEWAY_URL=http://127.0.0.1:8787 npm run test:smoke`.

The TV app builds for Chromium 79 (`vite.config.ts`) to cover older webOS engines; hls.js handles both MPEG-TS (demo/live) and fMP4 (go2rtc live) streams.

## Troubleshooting

- **TV can't load the app / connect**: the TV and Mac must be on the same reachable network; use the Mac's LAN IP (`http://<ip>:8787`), not `localhost`. Allow `node` through the macOS firewall if prompted. Test `http://<ip>:8787/api/health` from another device.
- **Pairing code errors**: the code is printed by the gateway terminal and `npm run pair-code`. After 8 wrong tries the address is locked for 5 minutes (restart the gateway to clear it immediately).
- **Live tiles show a retry/error**: check the gateway log (`gateway/data/gateway.log` under the service) and **Settings → Gateway & recorder** on the TV — usually a missing/incorrect `NVR_PASSWORD`, tunnel offline, or missing `go2rtc`/`dh-fwd` binaries (`npm run setup`).
- **No recordings**: confirm the camera records to the NVR and the date/time on the recorder is correct; try `PLAYBACK_MODE=rtsp` if `loadfile.cgi` is unsupported (no scrubbing, but plays). Playback availability/limits are shown on the Playback tab and in Settings.
- **`ares-install` fails**: TV must be in Developer Mode with Key Server on, `ares-setup-device` must use the TV's current IP and the passphrase shown in the Developer Mode app, and `ares-novacom --device tv --getkey` must have been run. Only one Developer Mode session is active per TV.
- **Gateway service won't start**: `tail -n 50 gateway/data/gateway.log`; verify `node --version` is 20+, `gateway/.env` exists, and port 8787 is free (`lsof -i :8787`).

## Security notes

- The gateway is meant for your trusted home/building LAN. It has no user accounts beyond the 6-digit pairing code; do not port-forward it to the internet.
- Camera credentials never leave the gateway: `go2rtc.yaml` and `.env` stay on the gateway host with restricted permissions, and the TV only stores the gateway URL and pairing token.
- `gateway/data/` (state, overrides, logs, cached clips) and `gateway/.env` are git-ignored.
