#!/usr/bin/env node
/**
 * Generate synthetic CCTV-style demo clips for demo mode.
 *
 * Each of the 16 demo channels gets a 60-second 960x540 H.264 loop split into
 * 1-second HLS segments, plus a poster frame. Everything is generated locally
 * with FFmpeg + resvg — no external footage or network access is required.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { loadConfig } from '../gateway/src/config.js';
import { DEMO_CAMERAS } from '../gateway/src/demo.js';

const config = loadConfig({ argv: [] });
const OUT = path.join(config.demoDir, 'segments');
const OVERLAYS = path.join(config.demoDir, 'overlays');
const MANIFEST = path.join(config.demoDir, 'manifest.json');

function findFfmpeg() {
  for (const bin of [config.ffmpeg.bin, 'ffmpeg']) {
    const res = spawnSync(bin, ['-version'], { stdio: 'ignore' });
    if (res.status === 0) return bin;
  }
  return null;
}

function findFont() {
  const candidates = [
    process.env.DEMO_FONT,
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/Library/Fonts/Arial Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file)) || null;
}

function run(bin, args) {
  const res = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed (${res.status}):\n${(res.stderr || '').slice(-1600)}`);
  }
}

function esc(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function overlaySvg(cam) {
  const accent = cam.accent;
  // Camera names/floors are drawn by the TV app itself, so the demo footage only
  // carries a discreet watermark — renaming a camera then visibly updates the screen.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <rect x="0" y="0" width="7" height="540" fill="${accent}"/>
  <rect x="0" y="0" width="960" height="92" fill="#02060c" fill-opacity="0.28"/>
  <rect x="0" y="454" width="960" height="86" fill="#02060c" fill-opacity="0.36"/>
  <circle cx="862" cy="44" r="4.5" fill="${accent}"/>
  <text x="930" y="49" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="15" letter-spacing="2" fill="#ffffff" fill-opacity="0.72">SYNTHETIC DEMO SIGNAL</text>
  <text x="930" y="500" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="1.5" fill="#ffffff" fill-opacity="0.5">LOOPING TEST FEED</text>
</svg>`;
}

// `--if-missing` lets `npm test` / smoke tests reuse an existing demo asset folder
// instead of regenerating the 88 MB of clips on every run.
if (process.argv.includes('--if-missing') && fs.existsSync(MANIFEST)) {
  console.log(`Demo assets already present in ${config.demoDir}`);
  process.exit(0);
}

const ffmpeg = findFfmpeg();
if (!ffmpeg) {
  console.error('FFmpeg is required to generate demo assets. Install it (macOS: brew install ffmpeg) and retry.');
  process.exit(1);
}
const font = findFont();
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(OVERLAYS, { recursive: true });
fs.mkdirSync(path.join(config.demoDir, 'posters'), { recursive: true });
const manifest = { generatedAt: new Date().toISOString(), channels: {} };

for (const cam of DEMO_CAMERAS) {
  const dir = path.join(OUT, String(cam.channel));
  fs.mkdirSync(dir, { recursive: true });
  for (const old of fs.readdirSync(dir)) {
    if (old.endsWith('.ts') || old.endsWith('.m3u8')) fs.rmSync(path.join(dir, old));
  }

  const svg = overlaySvg(cam);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 960 },
    font: {
      fontFiles: font ? [font] : [],
      loadSystemFonts: true,
      defaultFontFamily: 'Arial',
    },
  });
  const overlayPng = path.join(OVERLAYS, `${cam.channel}.png`);
  fs.writeFileSync(overlayPng, resvg.render().asPng());

  const tinted = [
    'testsrc2=size=960x540:rate=15',
    `hue=h=${cam.hue}:s=0.86`,
    'eq=brightness=-0.16:saturation=0.78:contrast=1.03',
    'noise=alls=6:allf=t+u',
  ].join(',');
  const filterComplex = `[0:v][1:v]overlay=shortest=1,format=yuv420p`;

  console.log(`Generating demo camera ${String(cam.channel).padStart(2, '0')}/16 — ${cam.floor} · ${cam.name}`);
  run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', tinted,
    '-loop', '1', '-framerate', '15', '-i', overlayPng,
    '-filter_complex', filterComplex,
    '-t', '60',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-tune', 'zerolatency',
    '-profile:v', 'main',
    '-pix_fmt', 'yuv420p',
    '-g', '15', '-keyint_min', '15', '-sc_threshold', '0',
    '-b:v', '700k', '-maxrate', '860k', '-bufsize', '1200k',
    '-an',
    '-f', 'hls',
    '-hls_time', '1',
    '-hls_list_size', '0',
    '-hls_segment_type', 'mpegts',
    '-hls_flags', 'independent_segments',
    '-hls_segment_filename', path.join(dir, 'seg_%03d.ts'),
    path.join(dir, 'loop.m3u8'),
  ]);

  const segCount = fs.readdirSync(dir).filter((f) => /^seg_\d{3}\.ts$/.test(f)).length;
  const posterSeg = path.join(dir, `seg_${String(Math.min(5, segCount - 1)).padStart(3, '0')}.ts`);
  run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', posterSeg,
    '-frames:v', '1',
    '-vf', 'scale=640:-2',
    '-q:v', '4',
    path.join(config.demoDir, 'posters', `${cam.channel}.jpg`),
  ]);
  manifest.channels[String(cam.channel)] = {
    segmentCount: segCount,
    floor: cam.floor,
    name: cam.name,
    accent: cam.accent,
  };
}

manifest.generatedAt = new Date().toISOString();
fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Demo assets ready in ${config.demoDir} (16 cameras).`);
