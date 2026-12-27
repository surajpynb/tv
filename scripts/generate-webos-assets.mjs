#!/usr/bin/env node
/**
 * Generates the webOS packaging assets (appinfo.json, launcher icons and splash
 * screen) into a staging directory. Rendered with resvg so no native image tools
 * are required.
 *
 *   node scripts/generate-webos-assets.mjs [outDir]   (default: build/webos)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.resolve(process.argv[2] || path.join(ROOT, 'build/webos'));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

export const APP_ID = 'com.instaon.tv';
export const APP_TITLE = 'InstaOn TV';

const FONT = { loadSystemFonts: true, defaultFontFamily: 'Helvetica Neue' };

/** Launcher icon artwork — a cyan camera glyph on a deep navy rounded tile. */
function iconSvg(size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 130 130">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#133d60"/>
      <stop offset="0.55" stop-color="#0a2137"/>
      <stop offset="1" stop-color="#050f1b"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.78" cy="0.1" r="0.9">
      <stop offset="0" stop-color="#38bdf8" stop-opacity="0.42"/>
      <stop offset="0.55" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#bae6fd"/>
      <stop offset="0.5" stop-color="#38bdf8"/>
      <stop offset="1" stop-color="#0284c7"/>
    </linearGradient>
  </defs>
  <rect width="130" height="130" rx="29" fill="url(#bg)"/>
  <rect width="130" height="130" rx="29" fill="url(#glow)"/>
  <rect x="1.25" y="1.25" width="127.5" height="127.5" rx="27.75" fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="2.5"/>
  <rect x="17" y="41" width="58" height="48" rx="12" fill="url(#accent)"/>
  <path d="M80 54.5 L107 42.5 Q112 40.2 112 45.5 V84.5 Q112 89.8 107 87.5 L80 75.5 Z" fill="url(#accent)" opacity="0.88"/>
  <circle cx="46" cy="65" r="15" fill="#06121f"/>
  <circle cx="46" cy="65" r="8.5" fill="url(#accent)"/>
  <circle cx="46" cy="65" r="3.8" fill="#06121f" opacity="0.55"/>
  <circle cx="41.5" cy="60.5" r="2.8" fill="#f0f9ff" opacity="0.92"/>
</svg>`;
}

/** 1920x1080 splash shown by webOS while the app is starting. */
function splashSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#08182a"/>
      <stop offset="0.55" stop-color="#06101d"/>
      <stop offset="1" stop-color="#030911"/>
    </linearGradient>
    <radialGradient id="g1" cx="0.84" cy="0.06" r="0.72">
      <stop offset="0" stop-color="#0ea5e9" stop-opacity="0.34"/>
      <stop offset="1" stop-color="#0ea5e9" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="g2" cx="0.08" cy="0.96" r="0.68">
      <stop offset="0" stop-color="#1d4ed8" stop-opacity="0.3"/>
      <stop offset="1" stop-color="#1d4ed8" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="64" height="64" patternUnits="userSpaceOnUse">
      <path d="M64 0 H0 V64" fill="none" stroke="#7dd3fc" stroke-opacity="0.055" stroke-width="1"/>
    </pattern>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#06101d" stop-opacity="0.55"/>
      <stop offset="0.45" stop-color="#06101d" stop-opacity="0"/>
      <stop offset="1" stop-color="#06101d" stop-opacity="0.55"/>
    </linearGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#bg)"/>
  <rect width="1920" height="1080" fill="url(#grid)"/>
  <rect width="1920" height="1080" fill="url(#fade)"/>
  <rect width="1920" height="1080" fill="url(#g1)"/>
  <rect width="1920" height="1080" fill="url(#g2)"/>

  <g transform="translate(882 278) scale(1.2)">
    <rect width="130" height="130" rx="29" fill="#0b2239"/>
    <rect x="1.25" y="1.25" width="127.5" height="127.5" rx="27.75" fill="none" stroke="#7dd3fc" stroke-opacity="0.32" stroke-width="2.5"/>
    <rect x="17" y="41" width="58" height="48" rx="12" fill="#38bdf8"/>
    <path d="M80 54.5 L107 42.5 Q112 40.2 112 45.5 V84.5 Q112 89.8 107 87.5 L80 75.5 Z" fill="#7dd3fc" opacity="0.9"/>
    <circle cx="46" cy="65" r="15" fill="#06121f"/>
    <circle cx="46" cy="65" r="8.5" fill="#7dd3fc"/>
    <circle cx="46" cy="65" r="3.8" fill="#06121f" opacity="0.55"/>
    <circle cx="41.5" cy="60.5" r="2.8" fill="#f0f9ff" opacity="0.92"/>
  </g>

  <text x="960" y="556" text-anchor="middle" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="104" font-weight="700" letter-spacing="-2" fill="#f1f5f9">InstaOn TV</text>
  <rect x="918" y="590" width="84" height="4" rx="2" fill="#38bdf8"/>
  <text x="960" y="652" text-anchor="middle" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="34" font-weight="400" fill="#94a3b8">Live camera wall for your building</text>

  <text x="960" y="984" text-anchor="middle" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="23" font-weight="500" letter-spacing="4" fill="#64748b">CONNECTING TO YOUR GATEWAY</text>
</svg>`;
}

function render(svg, width, outFile) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: FONT,
  });
  const png = resvg.render().asPng();
  fs.writeFileSync(outFile, png);
  return png.length;
}

export function webosAppInfo() {
  return {
    id: APP_ID,
    version: pkg.version,
    vendor: 'InstaOn TV',
    type: 'web',
    main: 'index.html',
    title: APP_TITLE,
    icon: 'icon.png',
    largeIcon: 'largeIcon.png',
    splashBackground: 'splash.png',
    bgColor: '#06101d',
    iconColor: '#38bdf8',
    appDescription: 'Live and recorded CP Plus InstaOn CCTV cameras on your TV',
    resolution: '1920x1080',
    disableBackHistoryAPI: true,
    checkUpdateOnLaunch: false,
    requiredACG: [],
  };
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const appInfoFile = path.join(OUT_DIR, 'appinfo.json');
  fs.writeFileSync(appInfoFile, `${JSON.stringify(webosAppInfo(), null, 2)}\n`);

  const sizes = [
    ['icon.png', 80],
    ['largeIcon.png', 130],
  ];
  for (const [name, size] of sizes) {
    const bytes = render(iconSvg(size), size, path.join(OUT_DIR, name));
    console.log(`  ${name.padEnd(14)} ${size}x${size}  ${(bytes / 1024).toFixed(1)} KB`);
  }
  const splashBytes = render(splashSvg(), 1920, path.join(OUT_DIR, 'splash.png'));
  console.log(`  ${'splash.png'.padEnd(14)} 1920x1080  ${(splashBytes / 1024).toFixed(1)} KB`);
  console.log(`  appinfo.json   ${APP_ID} v${pkg.version}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
