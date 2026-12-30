import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'web'),
  plugins: [react()],
  resolve: {
    alias: {
      '@firebase-config': path.resolve(import.meta.dirname, 'firebase-applet-config.json')
    }
  },
  build: {
    outDir: path.resolve(import.meta.dirname, 'web/dist'),
    emptyOutDir: true
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8080',
      '/health': 'http://localhost:8080'
    }
  }
});
