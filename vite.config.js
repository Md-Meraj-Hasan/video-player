import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
