// Prepara o corpo do gato (modelo "Fripouille", Sketchfab, CC BY 4.0) para o simulador.
//   1. usa a geometria de bind (o gato em pé), ignorando o esqueleto exportado com escalas
//      incoerentes entre as malhas;
//   2. alinha ao referencial dos órgãos (+X caudal, +Y dorsal, +Z esquerda, metros) e escala;
//   3. subdivide (ponto médio) para a barriga afundar sem facetar;
//   4. deforma o tronco para envolver a pele do modelo de órgãos (+ pelagem);
//   5. encaixa os olhos do modelo nas órbitas (achadas na malha da cabeça);
//   6. reconstrói physics.json com o envelope do tronco (abdômen), órgãos carimbados.
//
// Uso: npm run assets:cat   (lê a pele em public/assets/cat.glb, gerado por npm run assets)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import {
  ABDOMEN_PAD, H_ORGAN, bbox, buildPhysics, countBy, expandBbox, gridFromBox,
  openingCenter, signedVolume, unionBbox, voxelize, voxelizeEnvelope,
} from './physicsGrid.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'referencias', '3d_modelling_my_cat_fripouille.glb');
const OUT_DIR = path.join(ROOT, 'public', 'assets');

// ------------------------------------------------------------- parâmetros de encaixe
// Escala para o tronco do gato ficar do tamanho da pele do modelo de órgãos. u0 desloca o
// gato no eixo longo (valores maiores → órgãos mais caudais). d0 alinha a altura.
// O Fripouille tem pernas longas, então a altura é reduzida um pouco mais que o comprimento.
export const FIT = {
  scale: 0.000812,       // m por unidade do modelo (comprimento)
  scaleY: 0.000714,      // m por unidade do modelo (altura)
  scaleZ: 0.000812,      // m por unidade do modelo (largura)
  // +8 cm caudal: o bordo da pele dos órgãos coincide com o ânus (~0,19 m).
  u0: 92.5,              // posição (unidades do modelo, eixo longo) que vai para X = 0
  d0: 248.6,             // altura (unidades do modelo) que vai para Y = 0
};

// O tronco do gato é deformado para envolver a pele do modelo de órgãos: dorso, barriga e
// flancos de cada fatia em X passam a coincidir com os da pele + fur (pelagem). Peso 1 entre
// full[0] e full[1], caindo suavemente até zero em ramp de cada lado. Vértices abaixo de
// legHeight acima do chão (patas) não entram no perfil do gato.
export const WRAP = { fur: 0.003, full: [-0.03, 0.17], ramp: 0.06, bin: 0.01, legHeight: 0.08, mesh: false };
// Quarto traseiro: a partir de x[0]→x[1], a metade de baixo do tronco só desce perto da linha
// média (barriga entre as coxas); as coxas (|z| > thigh[1]) não são deformadas. band suaviza
// a transição em altura. X deslocado com FIT.u0 (gato 8 cm cranial).
const HIND = { x: [0.01, 0.04], thigh: [0.01, 0.025], band: 0.03 };
const ORGANS_GLB = path.join(OUT_DIR, 'cat.glb');

// Olhos: onde procurar as órbitas, em unidades do modelo (u = eixo longo, d = altura,
// l = distância da linha média; valem para qualquer FIT), quão côncavo o anel tem de ser,
// o tamanho do globo em relação à abertura e quanto ele afunda (negativo = para fora).
const EYES = { region: { uMax: -252, d: [360, 403], l: [7, 43] }, minConcavity: 1.0, size: 1.55, inset: -2.5 };

// ---------------------------------------------------------------------- utilidades

const subdivide = (mesh) => {
  const { pos, nrm, uv, idx } = mesh;
  const P = Array.from(pos), N = Array.from(nrm), U = Array.from(uv), out = [];
  const mid = new Map();
  const midpoint = (a, b) => {
    const key = a < b ? a * 1e7 + b : b * 1e7 + a;
    let m = mid.get(key);
    if (m !== undefined) return m;
    m = P.length / 3;
    for (let k = 0; k < 3; k++) P.push((P[a * 3 + k] + P[b * 3 + k]) / 2);
    const n = [0, 1, 2].map((k) => N[a * 3 + k] + N[b * 3 + k]);
    const l = Math.hypot(...n) || 1;
    N.push(n[0] / l, n[1] / l, n[2] / l);
    U.push((U[a * 2] + U[b * 2]) / 2, (U[a * 2 + 1] + U[b * 2 + 1]) / 2);
    mid.set(key, m);
    return m;
  };
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
    out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  return { pos: Float32Array.from(P), nrm: Float32Array.from(N), uv: Float32Array.from(U), idx: Uint32Array.from(out) };
};

/** Junta vértices de mesma posição (costuras de UV) → malha topológica para a física. */
const weld = (pos, idx) => {
  const map = new Map(), remap = new Int32Array(pos.length / 3), P = [];
  for (let v = 0; v < remap.length; v++) {
    const key = `${pos[v * 3].toFixed(6)},${pos[v * 3 + 1].toFixed(6)},${pos[v * 3 + 2].toFixed(6)}`;
    let w = map.get(key);
    if (w === undefined) { w = P.length / 3; map.set(key, w); P.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); }
    remap[v] = w;
  }
  return { pos: P, idx: Array.from(idx, (v) => remap[v]), remap };
};

// ---------------------------------------------------------------------- principal

const io = new NodeIO();
const src = await io.read(SRC);
const meshNamed = (name) => src.getRoot().listMeshes().find((m) => m.getName() === name).listPrimitives()[0];
const bodyPrim = meshNamed('high_poly_SHD_frip_0');
const eyePrim = meshNamed('eye2_SHD_eye_0');

// Eixo longo do corpo no plano XZ (PCA): o modelo vem girado ~26° e de cabeça para baixo.
const raw = bodyPrim.getAttribute('POSITION').getArray();
let mx = 0, mz = 0;
for (let i = 0; i < raw.length; i += 3) { mx += raw[i]; mz += raw[i + 2]; }
mx /= raw.length / 3; mz /= raw.length / 3;
let sxx = 0, szz = 0, sxz = 0;
for (let i = 0; i < raw.length; i += 3) { const dx = raw[i] - mx, dz = raw[i + 2] - mz; sxx += dx * dx; szz += dz * dz; sxz += dx * dz; }
const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz), ca = Math.cos(ang), sa = Math.sin(ang);
// base ortonormal (det +1): u = eixo longo (cabeça em −u), d = dorsal (−y do modelo), l = lateral
const rot = (x, y, z) => [x * ca + z * sa, -y, x * sa - z * ca];
const toFrame = (x, y, z) => {
  const [u, d, l] = rot(x - mx, y, z - mz);
  return [FIT.scale * (u - FIT.u0), FIT.scaleY * (d - FIT.d0), FIT.scaleZ * l];
};

/**
 * Perfil de uma malha por fatias em X: dorso e barriga perto da linha média (|z| < mid)
 * e meia largura na faixa do meio da altura. Vértices abaixo de minY (patas) não contam.
 * Mediana de 3 fatias, média móvel de 5 e interpolação linear: contínuo em X.
 */
const profile = (pos, mid, minY = -Infinity) => {
  const bins = new Map();
  const bin = (x) => {
    const b = Math.floor(x / WRAP.bin);
    if (!bins.has(b)) bins.set(b, { top: -Infinity, bot: Infinity, wid: 0 });
    return bins.get(b);
  };
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (Math.abs(z) < mid && y > minY) { const b = bin(x); b.top = Math.max(b.top, y); b.bot = Math.min(b.bot, y); }
  }
  for (let i = 0; i < pos.length; i += 3) {
    const b = bins.get(Math.floor(pos[i] / WRAP.bin));
    if (!b || !Number.isFinite(b.top)) continue;
    const y = pos[i + 1], q = (b.top - b.bot) / 4;
    if (y < minY) continue;
    if (y > b.bot + q && y < b.top - q) b.wid = Math.max(b.wid, Math.abs(pos[i + 2]));
  }
  const keys = [...bins.keys()].sort((a, c) => a - c);
  const median = (b, key) => {
    const vals = [b - 1, b, b + 1].map((k) => bins.get(k)?.[key]).filter((v) => Number.isFinite(v) && v !== 0);
    if (!vals.length) return NaN;
    vals.sort((a, c) => a - c);
    return vals[Math.floor(vals.length / 2)];
  };
  const smoothed = new Map();
  for (const key of ['top', 'bot', 'wid']) {
    const med = new Map(keys.map((b) => [b, median(b, key)]));
    const avg = new Map();
    for (const b of keys) {
      const vals = [-2, -1, 0, 1, 2].map((d) => med.get(b + d)).filter(Number.isFinite);
      avg.set(b, vals.length ? vals.reduce((a, c) => a + c, 0) / vals.length : NaN);
    }
    smoothed.set(key, avg);
  }
  return (x, key) => {
    const f = x / WRAP.bin - 0.5, b = Math.floor(f), t = f - b;
    const v0 = smoothed.get(key).get(b), v1 = smoothed.get(key).get(b + 1);
    if (!Number.isFinite(v0)) return v1;
    if (!Number.isFinite(v1)) return v0;
    return v0 + (v1 - v0) * t;
  };
};

const smooth01 = (t) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c); };
const wrapWeight = (x) => Math.min(smooth01((x - (WRAP.full[0] - WRAP.ramp)) / WRAP.ramp), smooth01(((WRAP.full[1] + WRAP.ramp) - x) / WRAP.ramp));

/**
 * Deforma o tronco: em cada fatia, [barriga, dorso] do gato → [barriga, dorso] da pele (com a
 * pelagem por fora); abaixo da barriga (patas) o deslocamento é uma translação; lateralmente
 * só alarga, para cobrir a pele (as coxas, mais largas, não são estreitadas).
 */
const wrapTrunk = async (pos) => {
  const organs = await io.read(ORGANS_GLB);
  const skinMesh = organs.getRoot().listMeshes().find((m) => m.getName() === 'skin');
  const skinAt = profile(skinMesh.listPrimitives()[0].getAttribute('POSITION').getArray(), 0.012);
  let floor = Infinity;
  for (let i = 1; i < pos.length; i += 3) floor = Math.min(floor, pos[i]);
  const catAt = profile(pos, 0.012, floor + WRAP.legHeight);
  let maxShift = 0;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], w = wrapWeight(x);
    if (w <= 0) continue;
    const ct = catAt(x, 'top'), cb = catAt(x, 'bot'), cw = catAt(x, 'wid');
    const st = skinAt(x, 'top') + WRAP.fur, sb = skinAt(x, 'bot') - WRAP.fur, sw = skinAt(x, 'wid') + WRAP.fur;
    if (![ct, cb, cw, st, sb, sw].every(Number.isFinite) || ct - cb < 0.05) continue;
    const y = pos[i + 1];
    let y2;
    if (y < cb) y2 = y + (sb - cb);
    else if (y > ct) y2 = y + (st - ct);
    else y2 = sb + ((y - cb) / (ct - cb)) * (st - sb);
    const zs = Math.max(1, sw / cw);
    // sem degraus: a máscara do quarto traseiro cresce de meia altura até HIND.band abaixo dela
    const keep = 1 - smooth01((x - HIND.x[0]) / (HIND.x[1] - HIND.x[0]))
      * smooth01((Math.abs(pos[i + 2]) - HIND.thigh[0]) / (HIND.thigh[1] - HIND.thigh[0]))
      * smooth01(((cb + ct) / 2 - y) / HIND.band);
    pos[i + 1] = y + w * keep * (y2 - y);
    pos[i + 2] *= 1 + w * (zs - 1);
    maxShift = Math.max(maxShift, Math.abs(w * keep * (y2 - y)));
  }
  console.log(`  tronco ajustado à pele dos órgãos (deslocamento máximo ${(maxShift * 1000).toFixed(0)} mm)`);
};

/** Normais suaves recalculadas da geometria (soldando as costuras de UV). */
const smoothNormals = (mesh) => {
  const w = weld(mesh.pos, mesh.idx);
  const acc = new Float64Array(w.pos.length);
  for (let t = 0; t < w.idx.length; t += 3) {
    const a = w.idx[t] * 3, b = w.idx[t + 1] * 3, c = w.idx[t + 2] * 3, P = w.pos;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) acc[v + k] += n[k];
  }
  for (let v = 0; v < w.remap.length; v++) {
    const o = w.remap[v] * 3, l = Math.hypot(acc[o], acc[o + 1], acc[o + 2]) || 1;
    for (let k = 0; k < 3; k++) mesh.nrm[v * 3 + k] = acc[o + k] / l;
  }
};

const rawN = bodyPrim.getAttribute('NORMAL').getArray();
const rawUV = bodyPrim.getAttribute('TEXCOORD_0').getArray();
const rawIdx = bodyPrim.getIndices().getArray();
let body = { pos: new Float32Array(raw.length), nrm: new Float32Array(raw.length), uv: Float32Array.from(rawUV), idx: Uint32Array.from(rawIdx) };
for (let i = 0; i < raw.length; i += 3) {
  body.pos.set(toFrame(raw[i], raw[i + 1], raw[i + 2]), i);
  // escala não uniforme: normais pela transposta inversa
  const r = rot(rawN[i], rawN[i + 1], rawN[i + 2]);
  const n = [r[0] / FIT.scale, r[1] / FIT.scaleY, r[2] / FIT.scaleZ];
  const l = Math.hypot(...n) || 1;
  body.nrm.set([n[0] / l, n[1] / l, n[2] / l], i);
}
// triângulos devem girar no sentido anti-horário visto de fora (volume com sinal > 0)
{
  const p = body.pos, ix = body.idx;
  let vol = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    vol += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  if (vol < 0) for (let t = 0; t < ix.length; t += 3) [ix[t + 1], ix[t + 2]] = [ix[t + 2], ix[t + 1]];
  console.log(`  orientação original dos triângulos: ${vol < 0 ? 'invertida (corrigida)' : 'correta'}`);
}

const level1 = subdivide(body);
const level2 = subdivide(level1);
// mesh: false — o wrap cola o tronco na pele dos órgãos; com o FIT caudal isso
// esmagava a garupa. Física continua a usar WRAP.full para o abdômen.
if (WRAP.mesh) await wrapTrunk(level2.pos);
level2.nrm = Float32Array.from(level2.nrm);
smoothNormals(level2);

// ------------------------------------------------------------- olhos
// Os olhos do modelo são duas meias-esferas (R = 0,2 no espaço próprio, que não bate com o
// do corpo: a exportação deixou escalas incoerentes). Cada uma é encaixada na órbita da
// cabeça, que é achada na própria malha: um anel de vértices côncavos de cada lado do rosto.
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Órbitas: anel côncavo (vértice abaixo da média dos vizinhos, ao longo da normal) na frente da cabeça. */
const findSockets = (mesh) => {
  const w = weld(mesh.pos, mesh.idx);
  const nV = w.pos.length / 3, P = w.pos;
  const nb = Array.from({ length: nV }, () => new Set()), nrm = new Float64Array(P.length);
  for (let t = 0; t < w.idx.length; t += 3) {
    const [a, b, c] = [w.idx[t], w.idx[t + 1], w.idx[t + 2]];
    nb[a].add(b); nb[a].add(c); nb[b].add(a); nb[b].add(c); nb[c].add(a); nb[c].add(b);
    const n = cross([0, 1, 2].map((k) => P[b * 3 + k] - P[a * 3 + k]), [0, 1, 2].map((k) => P[c * 3 + k] - P[a * 3 + k]));
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) nrm[v * 3 + k] += n[k];
  }
  const { region } = EYES;
  const xMax = FIT.scale * (region.uMax - FIT.u0);
  const y = region.d.map((d) => FIT.scaleY * (d - FIT.d0)), z = region.l.map((l) => FIT.scaleZ * l);
  const minConcavity = EYES.minConcavity * FIT.scale;
  return [1, -1].map((side) => {
    const ring = [];
    for (let v = 0; v < nV; v++) {
      const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], az = side * p[2];
      if (p[0] > xMax || p[1] < y[0] || p[1] > y[1] || az < z[0] || az > z[1]) continue;
      const avg = [0, 0, 0];
      for (const u of nb[v]) for (let k = 0; k < 3; k++) avg[k] += P[u * 3 + k] / nb[v].size;
      const n = norm([nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]]);
      if (dot([0, 1, 2].map((k) => avg[k] - p[k]), n) > minConcavity) ring.push(p);
    }
    if (ring.length < 6) throw new Error(`olhos: órbita ${side > 0 ? 'esquerda' : 'direita'} não encontrada (${ring.length} vértices)`);
    const c = [0, 1, 2].map((k) => ring.reduce((s, p) => s + p[k], 0) / ring.length);
    // normal do plano do anel = autovetor de menor autovalor da covariância (potência em tr·I − C)
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const p of ring) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += (p[i] - c[i]) * (p[j] - c[j]);
    const tr = C[0][0] + C[1][1] + C[2][2];
    let N = [-1, 0, side * 0.3];
    for (let it = 0; it < 200; it++) N = norm([0, 1, 2].map((i) => tr * N[i] - (C[i][0] * N[0] + C[i][1] * N[1] + C[i][2] * N[2])));
    if (N[0] > 0) N = N.map((v) => -v); // para fora = para a frente (−X)
    const rim = ring.reduce((s, p) => { const d = p.map((v, k) => v - c[k]); const along = dot(d, N); return s + Math.sqrt(Math.max(0, dot(d, d) - along * along)); }, 0) / ring.length;
    return { centre: c, normal: N, rim, count: ring.length };
  });
};

const eyePos = eyePrim.getAttribute('POSITION').getArray();
const eyeNrm = eyePrim.getAttribute('NORMAL').getArray();
const eyeUV = eyePrim.getAttribute('TEXCOORD_0').getArray();
const eyeIdx = eyePrim.getIndices().getArray();
const nEye = eyePos.length / 3;

/** As duas meias-esferas: componentes conexos, cada um com centro e raio por ajuste de esfera. */
const eyeHalves = () => {
  const parent = Int32Array.from({ length: nEye }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  for (let t = 0; t < eyeIdx.length; t += 3) { parent[find(eyeIdx[t])] = find(eyeIdx[t + 1]); parent[find(eyeIdx[t + 2])] = find(eyeIdx[t + 1]); }
  const groups = new Map();
  for (let v = 0; v < nEye; v++) { const r = find(v); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(v); }
  const halves = [...groups.values()].filter((g) => g.length > 20).map((vs) => {
    // |p|² = 2c·p + (R² − |c|²): sistema linear 4×4
    const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], b = [0, 0, 0, 0];
    for (const v of vs) {
      const p = [eyePos[v * 3], eyePos[v * 3 + 1], eyePos[v * 3 + 2]], row = [2 * p[0], 2 * p[1], 2 * p[2], 1], y = dot(p, p);
      for (let i = 0; i < 4; i++) { b[i] += row[i] * y; for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j]; }
    }
    const M = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < 4; i++) {
      let p = i; for (let r = i + 1; r < 4; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
      [M[i], M[p]] = [M[p], M[i]];
      const d = M[i][i]; for (let k = 0; k < 5; k++) M[i][k] /= d;
      for (let r = 0; r < 4; r++) if (r !== i) { const f = M[r][i]; for (let k = 0; k < 5; k++) M[r][k] -= f * M[i][k]; }
    }
    const centre = [M[0][4], M[1][4], M[2][4]], R = Math.sqrt(M[3][4] + dot(centre, centre));
    // frente = do centro ao vértice com UV mais perto do meio da textura (pupila)
    let best = vs[0], bd = Infinity;
    for (const v of vs) { const d = Math.hypot(eyeUV[v * 2] - 0.5, eyeUV[v * 2 + 1] - 0.5); if (d < bd) { bd = d; best = v; } }
    const f = norm([0, 1, 2].map((k) => eyePos[best * 3 + k] - centre[k]));
    // em cima = +Y do modelo (pupila vertical), ortogonalizado
    const s = norm(cross(f, [0, 1, 0])), u = cross(s, f);
    return { vs, centre, R, f, s, u };
  });
  if (halves.length !== 2) throw new Error(`olhos: esperava 2 meias-esferas, achei ${halves.length}`);
  return halves;
};

const eyesOut = { pos: new Float32Array(eyePos.length), nrm: new Float32Array(eyeNrm.length), uv: Float32Array.from(eyeUV), idx: Uint32Array.from(eyeIdx) };
{
  const sockets = findSockets(body);
  const halves = eyeHalves();
  sockets.forEach((so, i) => {
    const h = halves[i];
    // globo um pouco maior que a abertura, afundado até a borda da órbita cobrir o equador
    const r = so.rim * EYES.size;
    const depth = Math.sqrt(r * r - so.rim * so.rim) + EYES.inset * FIT.scale;
    const base = so.centre.map((v, k) => v - so.normal[k] * depth);
    const F = so.normal, S = norm(cross(F, [0, 1, 0])), U = cross(S, F);
    const k = r / h.R;
    for (const v of h.vs) {
      const local = [0, 1, 2].map((q) => eyePos[v * 3 + q] - h.centre[q]);
      const n = [eyeNrm[v * 3], eyeNrm[v * 3 + 1], eyeNrm[v * 3 + 2]];
      const [lf, ls, lu] = [dot(local, h.f), dot(local, h.s), dot(local, h.u)];
      const [nf, ns, nu] = [dot(n, h.f), dot(n, h.s), dot(n, h.u)];
      for (let q = 0; q < 3; q++) {
        eyesOut.pos[v * 3 + q] = base[q] + k * (lf * F[q] + ls * S[q] + lu * U[q]);
        eyesOut.nrm[v * 3 + q] = nf * F[q] + ns * S[q] + nu * U[q];
      }
    }
    console.log(`  olho ${i ? 'direito' : 'esquerdo'}: órbita em ${so.centre.map((v) => (v * 1000).toFixed(1)).join(', ')} mm (${so.count} vértices), abertura ${(so.rim * 2000).toFixed(1)} mm, globo ${(r * 2000).toFixed(1)} mm`);
  });
}

// ------------------------------------------------------------- escrita
const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene('gato');
const tex = (srcTex) => doc.createTexture(srcTex.getName()).setImage(srcTex.getImage()).setMimeType(srcTex.getMimeType());
const srcMat = bodyPrim.getMaterial();
const bodyMat = doc.createMaterial('pelagem')
  .setBaseColorTexture(tex(srcMat.getBaseColorTexture()))
  .setMetallicRoughnessTexture(tex(srcMat.getMetallicRoughnessTexture()))
  .setNormalTexture(tex(srcMat.getNormalTexture()))
  .setMetallicFactor(0).setRoughnessFactor(0.85).setDoubleSided(false);
const eyeMat = doc.createMaterial('olhos').setBaseColorTexture(tex(eyePrim.getMaterial().getBaseColorTexture()))
  .setMetallicFactor(0).setRoughnessFactor(0.15);
const addMesh = (name, m, mat) => {
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(m.pos).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(m.nrm).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(m.uv).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(m.idx).setBuffer(buffer))
    .setMaterial(mat);
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
};
addMesh('cat_body', level2, bodyMat);
addMesh('cat_eyes', eyesOut, eyeMat);
doc.getRoot().getAsset().extras = {
  source: '3d modelling my cat: Fripouille, by guillaume bolis (CC-BY-4.0)',
  url: 'https://sketchfab.com/3d-models/3d-modelling-my-cat-fripouille-0ab14bf98e754f8d90fe1bf1c84ca66c',
};
fs.mkdirSync(OUT_DIR, { recursive: true });
const glb = await io.writeBinary(doc);
fs.writeFileSync(path.join(OUT_DIR, 'cat-body.glb'), glb);

let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < level2.pos.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], level2.pos[i + k]); hi[k] = Math.max(hi[k], level2.pos[i + k]); }

console.log(`cat-body.glb: ${(glb.byteLength / 1e6).toFixed(1)} MB · corpo ${level2.idx.length / 3} triângulos · olhos ${eyeIdx.length / 3}`);
console.log(`  caixa do gato (m): min ${lo.map((v) => v.toFixed(3))} max ${hi.map((v) => v.toFixed(3))}`);

// ------------------------------------------------------------- física: envelope do tronco
const organsDoc = await io.read(ORGANS_GLB);
const meshOf = (name) => {
  const mesh = organsDoc.getRoot().listMeshes().find((m) => m.getName() === name);
  if (!mesh) throw new Error(`mesh ${name} não encontrado em cat.glb`);
  const prim = mesh.listPrimitives()[0];
  return { positions: prim.getAttribute('POSITION').getArray(), indices: prim.getIndices().getArray() };
};
const organMeshes = {
  kidney_right: meshOf('kidney_right'),
  kidney_left: meshOf('kidney_left'),
  bladder: meshOf('bladder'),
};
const organGrids = {};
for (const [id, mesh] of Object.entries(organMeshes)) {
  organGrids[id] = { ...voxelize(mesh, H_ORGAN), volumeMl: Math.abs(signedVolume(mesh)) * 1e6 };
}
let floor = Infinity;
for (let i = 1; i < level2.pos.length; i += 3) floor = Math.min(floor, level2.pos[i]);
const x0 = WRAP.full[0] - WRAP.ramp, x1 = WRAP.full[1] + WRAP.ramp;
const minY = floor + WRAP.legHeight;
const trunkLo = [Infinity, Infinity, Infinity], trunkHi = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < level2.pos.length; i += 3) {
  const x = level2.pos[i], y = level2.pos[i + 1];
  if (x < x0 || x > x1 || y < minY) continue;
  for (let k = 0; k < 3; k++) {
    trunkLo[k] = Math.min(trunkLo[k], level2.pos[i + k]);
    trunkHi[k] = Math.max(trunkHi[k], level2.pos[i + k]);
  }
}
const pad = ABDOMEN_PAD.map((p) => p + H_ORGAN);
const abdomen = expandBbox(unionBbox([
  { lo: trunkLo, hi: trunkHi },
  bbox(organMeshes.kidney_right.positions),
  bbox(organMeshes.kidney_left.positions),
  bbox(organMeshes.bladder.positions),
]), pad);
const { origin, dims } = gridFromBox(abdomen);
console.log(`Voxelizando tronco do gato no abdômen ${dims.join('×')} @ ${H_ORGAN * 1000} mm ...`);
const catSurface = { positions: level2.pos, indices: level2.idx };
const envelope = voxelizeEnvelope(catSurface, H_ORGAN, { origin, dims });
const wrap = { full: WRAP.full, ramp: WRAP.ramp, legY: minY };
const { physics, organCounts, cells } = buildPhysics({
  envelope, origin, dims, organGrids, neck: openingCenter(organMeshes.bladder), wrap,
});
fs.writeFileSync(path.join(OUT_DIR, 'physics.json'), JSON.stringify(physics));
console.log(`física (envelope do gato): grade ${dims.join('×')}, ${cells.length} células`);
console.log(`  órgãos carimbados:`, organCounts);
console.log(`  por região/nível:`, countBy(cells));
console.log(`  wrap full=${wrap.full} ramp=${wrap.ramp} legY=${wrap.legY.toFixed(3)}`);

