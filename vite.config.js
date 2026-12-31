import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsDir: 'assets',
    rollupOptions: {
      input: {
        main: resolve(process.cwd(), 'index.html'),
      downloader: resolve(process.cwd(), 'download-center.html'),
        video: resolve(process.cwd(), 'video-player.html'),
        stream: resolve(process.cwd(), 'nice-stream.html')
      }
    }
  }
});
