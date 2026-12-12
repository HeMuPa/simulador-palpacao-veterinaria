import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));
const wasmSrc = path.join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const mediapipePublic = path.join(root, 'public', 'mediapipe');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

function copyIfStale(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const have = fs.existsSync(dest) ? fs.statSync(dest) : null;
  const want = fs.statSync(src);
  if (!have || have.size !== want.size || have.mtimeMs < want.mtimeMs) {
    fs.copyFileSync(src, dest);
  }
}

/** Copia o WASM instalado (e baixa o .task se faltar) para public/, sem CDN. */
function mediapipeAssets(): Plugin {
  return {
    name: 'mediapipe-assets',
    async buildStart() {
      if (!fs.existsSync(wasmSrc)) {
        throw new Error('Falta @mediapipe/tasks-vision: rode npm install');
      }
      for (const name of fs.readdirSync(wasmSrc)) {
        copyIfStale(path.join(wasmSrc, name), path.join(mediapipePublic, 'wasm', name));
      }
      const modelDest = path.join(mediapipePublic, 'hand_landmarker.task');
      if (!fs.existsSync(modelDest) || fs.statSync(modelDest).size < 1024) {
        const res = await fetch(MODEL_URL);
        if (!res.ok) throw new Error(`Falha ao baixar o modelo MediaPipe (${res.status})`);
        fs.mkdirSync(mediapipePublic, { recursive: true });
        fs.writeFileSync(modelDest, Buffer.from(await res.arrayBuffer()));
      }
    },
  };
}

export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 8000 },
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
  plugins: [mediapipeAssets()],
});
