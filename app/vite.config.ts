import { defineConfig } from 'vite';

// webOS 22 (and older) TVs ship an older Chromium engine than desktop Chrome.
// Keep the build target conservative so the bundle runs on those TVs.
export default defineConfig({
  base: './',
  build: {
    target: ['chrome79'],
    cssTarget: 'chrome79',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
