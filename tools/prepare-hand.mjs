// Prepara a malha da mão ("Human Hand Base Mesh", ferrumiron6, Sketchfab) para ser a pele
// do esqueleto de 21 pontos do MediaPipe Hands (src/app/handMesh.ts).
//
// A malha é estática (sem esqueleto): é uma mão DIREITA aberta, no referencial do próprio
// mesh: +x para o lado do polegar, −y para a palma, +z do punho para os dedos.
//   1. REST: posição dos 21 pontos do MediaPipe nesta malha em repouso. Estimados da
//      geometria: linha central de cada dedo (meio da espessura em fatias acima da membrana
//      entre os dedos), juntas em proporções anatômicas a partir da base do dedo
//      (falanges ~45 / 30 / 25 % do comprimento; ~74 % do dedo fica acima da membrana),
//      punho no início da palma, polegar pelo eixo da membrana à ponta.
//   2. Ossos: palma (punho → base do médio) e 3 segmentos por dedo, polegar incluído.
//   3. Pesos: cada vértice segue a palma e os ossos de UM dedo (o mais próximo), com peso
//      ∝ 1 / (d + ε)⁴ pela distância ao segmento. Assim um dedo não puxa a pele do vizinho.
//      O antebraço (abaixo do punho) segue só a palma.
//   4. Solda: o arquivo duplica vértices nas costuras da textura (que não usamos); eles
//      são soldados pela posição, para as normais serem contínuas e as bordas reais.
//   5. Tampa: depois da solda a única abertura é o corte do antebraço; cada contorno de
//      borda fechado vira um leque de triângulos (orientação igual à dos vizinhos).
//
// Uso: npm run assets:hand   (lê referencias/human_hand_base_mesh.glb)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'referencias', 'human_hand_base_mesh.glb');
const OUT = path.join(ROOT, 'public', 'assets', 'hand.json');

/** Os 21 pontos do MediaPipe na malha em repouso (unidades do mesh). Ver cabeçalho. */
const REST = [
  [0.0322, -0.0297, 0.33], // 0 punho
  [0.19, -0.0289, 0.47], [0.26, 0.0079, 0.7], [0.4117, -0.0141, 0.8642], [0.4903, -0.025, 0.9445], // polegar
  [0.1931, 0.0255, 0.7768], [0.1995, 0.0294, 1.0899], [0.2037, -0.0176, 1.2896], [0.2063, -0.0478, 1.4178], // indicador
  [0.0441, 0.0103, 0.7981], [0.0422, 0.0068, 1.1089], [0.0409, -0.063, 1.3073], [0.0401, -0.1077, 1.4344], // médio
  [-0.1036, -0.0052, 0.7954], [-0.1037, -0.0289, 1.0568], [-0.1037, -0.1072, 1.2236], [-0.1038, -0.1555, 1.3265], // anelar
  [-0.2224, 0.0004, 0.759], [-0.2359, -0.0473, 0.9777], [-0.2445, -0.1151, 1.1174], [-0.2495, -0.1549, 1.1994], // mínimo
];

/** Cadeias (punho excluído): polegar, indicador, médio, anelar, mínimo. */
const CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
/** Osso 0 = palma; depois 3 segmentos por cadeia, na ordem de CHAINS. */
const BONES = [[0, 9], ...CHAINS.flatMap((c) => [[c[0], c[1]], [c[1], c[2]], [c[2], c[3]]])];
/** Segmentos que representam a palma (para a distância do vértice à palma). */
const PALM_SEGMENTS = [[0, 5], [0, 9], [0, 13], [0, 17], [5, 9], [9, 13], [13, 17], [0, 1]];
const EPS = 0.01;
const MAX_INFLUENCES = 4;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function segmentDistance(p, a, b) {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / dot(ab, ab)));
  const d = sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]);
  return Math.sqrt(dot(d, d));
}

const doc = await new NodeIO().read(SRC);
const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
const rawPos = prim.getAttribute('POSITION').getArray();
const rawIdx = prim.getIndices().getArray();

// solda pela posição (as cópias das costuras de UV viram um vértice só)
const pos = [];
const weld = new Map();
const remap = new Uint32Array(rawPos.length / 3);
for (let v = 0; v < remap.length; v++) {
  const k = `${rawPos[v * 3].toFixed(5)},${rawPos[v * 3 + 1].toFixed(5)},${rawPos[v * 3 + 2].toFixed(5)}`;
  let id = weld.get(k);
  if (id === undefined) { id = pos.length / 3; weld.set(k, id); pos.push(rawPos[v * 3], rawPos[v * 3 + 1], rawPos[v * 3 + 2]); }
  remap[v] = id;
}
const idx = Array.from(rawIdx, (v) => remap[v]);

// tampa das aberturas: arestas usadas por um só triângulo formam contornos
const edgeUse = new Map();
for (let t = 0; t < idx.length; t += 3)
  for (let e = 0; e < 3; e++) {
    const a = idx[t + e], b = idx[t + (e + 1) % 3], k = a < b ? `${a},${b}` : `${b},${a}`;
    const u = edgeUse.get(k);
    if (u) u.count++; else edgeUse.set(k, { count: 1, a, b });
  }
const next = new Map(); // borda orientada como no triângulo dono: a → b
for (const { count, a, b } of edgeUse.values()) if (count === 1) next.set(a, b);
let caps = 0;
const visited = new Set();
for (const start of next.keys()) {
  if (visited.has(start)) continue;
  const loop = [];
  for (let v = start; v !== undefined && !visited.has(v); v = next.get(v)) { visited.add(v); loop.push(v); }
  if (loop.length < 3 || next.get(loop[loop.length - 1]) !== loop[0]) continue; // só contornos fechados
  const c = [0, 0, 0];
  for (const v of loop) for (let k = 0; k < 3; k++) c[k] += pos[v * 3 + k] / loop.length;
  const ci = pos.length / 3;
  pos.push(...c);
  // aresta do vizinho é a → b; na tampa ela aparece b → a (mesma orientação da superfície)
  for (let i = 0; i < loop.length; i++) idx.push(loop[(i + 1) % loop.length], loop[i], ci);
  caps++;
}
const n = pos.length / 3;

const joints = new Uint8Array(n * MAX_INFLUENCES);
const weights = new Float32Array(n * MAX_INFLUENCES);
const count = new Array(BONES.length).fill(0);
for (let v = 0; v < n; v++) {
  const p = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  const dPalm = p[2] < REST[0][2]
    ? 0
    : Math.min(...PALM_SEGMENTS.map(([a, b]) => segmentDistance(p, REST[a], REST[b])));
  // dedo mais próximo: só os ossos dele competem com a palma
  let chain = 0, best = Infinity;
  CHAINS.forEach((c, k) => {
    for (let s = 0; s < 3; s++) {
      const d = segmentDistance(p, REST[c[s]], REST[c[s + 1]]);
      if (d < best) { best = d; chain = k; }
    }
  });
  const cand = [[0, dPalm]];
  for (let s = 0; s < 3; s++) {
    const bone = 1 + chain * 3 + s;
    cand.push([bone, segmentDistance(p, REST[BONES[bone][0]], REST[BONES[bone][1]])]);
  }
  const w = cand.map(([, d]) => 1 / (d + EPS) ** 4);
  const sum = w.reduce((a, b) => a + b, 0);
  cand.forEach(([bone], k) => {
    joints[v * MAX_INFLUENCES + k] = bone;
    weights[v * MAX_INFLUENCES + k] = w[k] / sum;
  });
  count[cand[w.indexOf(Math.max(...w))][0]]++;
}

const round = (a, d) => Array.from(a, (x) => +x.toFixed(d));
const out = {
  source: 'Human Hand Base Mesh, ferrumiron6 (https://sketchfab.com/3d-models/human-hand-base-mesh-eaaa6a35c6bb48bda6524de748695be4), Sketchfab Standard',
  hand: 'right',
  units: 'mesh',
  rest: REST,
  bones: BONES,
  positions: round(pos, 5),
  indices: Array.from(idx),
  joints: Array.from(joints),
  weights: round(weights, 4),
};
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`solda: ${rawPos.length / 3} → ${(pos.length / 3) - caps} vértices`);
console.log(`hand.json: ${n} vértices, ${idx.length / 3} triângulos, ${BONES.length} ossos, ${caps} abertura(s) tampada(s) (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
console.log('  vértices por osso dominante:', count.join(' '));
