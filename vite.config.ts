import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 8000 },
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
});
