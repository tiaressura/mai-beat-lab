// Vite config for the renderer (React + Tailwind v4).
// base: './' so the built index.html loads its assets over file:// inside Electron.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  server: { port: 5173, strictPort: true },
  // Tone.js + React make one ~600 kB bundle. It loads from local disk, so splitting it
  // gains nothing in a desktop app — raise the limit to silence Vite's web-oriented warning.
  build: { outDir: 'dist', emptyOutDir: true, target: 'chrome120', chunkSizeWarningLimit: 1500 },
});
