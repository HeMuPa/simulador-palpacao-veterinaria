import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/** WASM do MediaPipe servido pelo próprio app (sem depender da CDN a cada abertura). */
const MEDIAPIPE_WASM = path.join(path.dirname(fileURLToPath(import.meta.url)), 'node_modules/@mediapipe/tasks-vision/wasm');

function mediapipeWasm(): Plugin {
  return {
    name: 'mediapipe-wasm',
    configureServer(server) {
      server.middlewares.use('/mediapipe/wasm', (req, res, next) => {
        const file = path.join(MEDIAPIPE_WASM, decodeURIComponent((req.url ?? '').split('?')[0]));
        if (!file.startsWith(MEDIAPIPE_WASM) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const name of fs.readdirSync(MEDIAPIPE_WASM))
        this.emitFile({ type: 'asset', fileName: `mediapipe/wasm/${name}`, source: fs.readFileSync(path.join(MEDIAPIPE_WASM, name)) });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [mediapipeWasm()],
  build: { chunkSizeWarningLimit: 8000 },
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
});
