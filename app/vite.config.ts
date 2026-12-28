import { defineConfig, type Plugin } from 'vite';

// Packaged webOS apps are loaded from file:// inside the TV's web app runtime. Module
// scripts and `crossorigin` assets are fetched with CORS, which file:// pages cannot
// satisfy (desktop Chrome blocks them the same way). The app is bundled to a single
// classic script, so emit plain <script defer> / <link> tags instead.
function classicFileProtocolHtml(): Plugin {
  return {
    name: 'classic-file-protocol-html',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml(html) {
      return html
        .replace(/<script type="module" crossorigin src=/g, '<script defer src=')
        .replace(/<script type="module" src=/g, '<script defer src=')
        .replace(/ crossorigin/g, '');
    },
  };
}

// webOS 22 (and older) TVs ship an older Chromium engine than desktop Chrome.
// Keep the build target conservative so the bundle runs on those TVs.
export default defineConfig({
  base: './',
  plugins: [classicFileProtocolHtml()],
  build: {
    target: ['chrome79'],
    cssTarget: 'chrome79',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    modulePreload: false,
    chunkSizeWarningLimit: 900,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
