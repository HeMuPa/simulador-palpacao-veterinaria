// Converte o modelo do Sketchfab (71 MB) em um GLB leve com um mesh por órgão
// e gera UMA grade de física mista (órgãos 2 mm, pele 4 mm, preenchimento 8 mm).
//
// Uso: npm run assets
//
// Saídas:
//   public/assets/cat.glb       meshes de exibição (metros, eixo +Y = dorsal)
//   public/assets/physics.json  volume conectado (h0, origin, dims, cells, neck)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { MeshoptSimplifier } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'referencias', 'normal_feline_anatomy_-_digestive_system.glb');
const OUT_DIR = path.join(ROOT, 'public', 'assets');

const H_BASE = 0.006; // m, célula base
const H_ORGAN = H_BASE; // m, rins e bexiga (nível 0)
const H_SKIN = H_BASE * 2;  // m, casca externa (nível 1)
const H_FILL = H_BASE * 4;  // m, preenchimento do abdômen (nível 2)
const SKIN_BAND_FINE = Math.round(H_SKIN / H_ORGAN); // 2 células finas = 4 mm
const FILL_STRIDE = Math.round(H_FILL / H_ORGAN);    // 4
const ABDOMEN_PAD = [0.02, 0.035, 0.018]; // m além da união dos órgãos (parede do corpo)

/** Rótulos na grade fina: 0 = vazio. Os ids gravados em physics.json são estes menos 1. */
const EMPTY = 0;
const REGIONS = ['kidney_right', 'kidney_left', 'bladder', 'fill', 'skin'];
const REGION = {
  kidney_right: 1,
  kidney_left: 2,
  bladder: 3,
  fill: 4,
  skin: 5,
};

// Material de origem -> órgão de saída e alvo de triângulos para exibição
const ORGANS = {
  default_09c_Kidneys_1: { id: 'kidneys', tris: 32000 },
  default_10_Bladder_1: { id: 'bladder', tris: 16000 },
  default_00b_Skin_dec: { id: 'skin', tris: 30000 },
  default_05b_Liver_1: { id: 'liver', tris: 30000 },
  default_06b_Intestines_dec: { id: 'intestines', tris: 40000 },
  default_08_Stomach_UpperGI_1: { id: 'stomach', tris: 16000 },
  default_07b_Pancreas_dec: { id: 'pancreas', tris: 8000 },
  default_01c_Blood_Volume_ab_dec: { id: 'vessels', tris: 16000 },
};

// ---------------------------------------------------------------- leitura GLB

function readGlb(file) {
  const buf = fs.readFileSync(file);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen + 8;
  const binLen = buf.readUInt32LE(20 + jsonLen);
  const bin = buf.subarray(binStart, binStart + binLen);
  return { json, bin };
}

function readAccessor(gltf, index) {
  const { json, bin } = gltf;
  const acc = json.accessors[index];
  const view = json.bufferViews[acc.bufferView];
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
  const Ctor = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[acc.componentType];
  const elemSize = Ctor.BYTES_PER_ELEMENT * comps;
  const stride = view.byteStride || elemSize;
  const base = (view.byteOffset || 0) + (acc.byteOffset || 0);
  const out = new (acc.componentType === 5126 ? Float32Array : Uint32Array)(acc.count * comps);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < comps; c++) {
      const off = base + i * stride + c * Ctor.BYTES_PER_ELEMENT;
      out[i * comps + c] =
        acc.componentType === 5126 ? dv.getFloat32(off, true)
        : acc.componentType === 5125 ? dv.getUint32(off, true)
        : acc.componentType === 5123 ? dv.getUint16(off, true)
        : dv.getUint8(off);
    }
  }
  return out;
}

// ------------------------------------------------------------ utilidades mesh

/** Junta vértices com posição idêntica (costuras de UV/normal) e remove os não usados. */
function weld(positions, indices) {
  const remap = MeshoptSimplifier.generatePositionRemap(positions, 3);
  const idx = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) idx[i] = remap[indices[i]];
  return compact(positions, idx);
}

function compact(positions, indices) {
  const map = new Int32Array(positions.length / 3).fill(-1);
  let n = 0;
  const outIdx = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i];
    if (map[v] < 0) map[v] = n++;
    outIdx[i] = map[v];
  }
  const outPos = new Float32Array(n * 3);
  for (let v = 0; v < map.length; v++) {
    if (map[v] < 0) continue;
    outPos.set(positions.subarray(v * 3, v * 3 + 3), map[v] * 3);
  }
  return { positions: outPos, indices: outIdx };
}

function simplify(mesh, targetTris) {
  if (mesh.indices.length / 3 <= targetTris) return mesh;
  const [idx] = MeshoptSimplifier.simplify(mesh.indices, mesh.positions, 3, targetTris * 3, 0.05, []);
  return compact(mesh.positions, idx);
}

function vertexNormals(positions, indices) {
  const n = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) { n[v] += nx; n[v + 1] += ny; n[v + 2] += nz; }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
  }
  return n;
}

/** Componentes conexos (por vértice compartilhado) -> lista de arrays de índices. */
function components(mesh) {
  const nv = mesh.positions.length / 3;
  const parent = new Int32Array(nv).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const { indices } = mesh;
  for (let t = 0; t < indices.length; t += 3) {
    const a = find(indices[t]), b = find(indices[t + 1]), c = find(indices[t + 2]);
    parent[a] = b; parent[find(c)] = find(b);
  }
  const groups = new Map();
  for (let t = 0; t < indices.length; t += 3) {
    const r = find(indices[t]);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(indices[t], indices[t + 1], indices[t + 2]);
  }
  return [...groups.values()].map((idx) => compact(mesh.positions, Uint32Array.from(idx)));
}

function signedVolume(mesh) {
  const p = mesh.positions, idx = mesh.indices;
  let v = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
       - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
       + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

function bbox(positions) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], positions[i + k]); hi[k] = Math.max(hi[k], positions[i + k]); }
  return { lo, hi, center: lo.map((l, k) => (l + hi[k]) / 2) };
}

function merge(meshes) {
  let nv = 0, ni = 0;
  for (const m of meshes) { nv += m.positions.length; ni += m.indices.length; }
  const positions = new Float32Array(nv), indices = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const m of meshes) {
    positions.set(m.positions, vo);
    for (let i = 0; i < m.indices.length; i++) indices[io + i] = m.indices[i] + vo / 3;
    vo += m.positions.length; io += m.indices.length;
  }
  return { positions, indices };
}

/** Centro das arestas de borda (abertura do mesh), ou null se o mesh é fechado. */
function openingCenter(mesh) {
  const count = new Map();
  const { indices } = mesh;
  for (let t = 0; t < indices.length; t += 3)
    for (const [a, b] of [[indices[t], indices[t + 1]], [indices[t + 1], indices[t + 2]], [indices[t + 2], indices[t]]]) {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      count.set(key, (count.get(key) || 0) + 1);
    }
  const verts = new Set();
  for (const [key, c] of count) if (c === 1) for (const v of key.split(',')) verts.add(+v);
  if (verts.size === 0) return null;
  const c = [0, 0, 0];
  for (const v of verts) for (let k = 0; k < 3; k++) c[k] += mesh.positions[v * 3 + k] / verts.size;
  return c;
}

// ------------------------------------------------------ grade de física (voxel)

/**
 * Marca as células de uma grade regular cujo centro está dentro da superfície.
 * Teste dentro/fora por paridade de cruzamentos de raios nos 3 eixos (voto da
 * maioria), o que tolera pequenas aberturas como o colo da bexiga.
 */
function voxelize(surface, h, grid) {
  const { lo, hi } = bbox(surface.positions);
  const origin = grid?.origin ?? lo.map((l) => l - h);
  const dims = grid?.dims ?? lo.map((l, k) => Math.ceil((hi[k] - l) / h) + 2);
  const [nx, ny, nz] = dims;
  const votes = new Uint8Array(nx * ny * nz);
  const p = surface.positions, idx = surface.indices;

  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, c = (a + 2) % 3;
    const nb = dims[b], nc = dims[c];
    const columns = Array.from({ length: nb * nc }, () => []);
    for (let t = 0; t < idx.length; t += 3) {
      const v = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
      const B = v.map((o) => p[o + b]), C = v.map((o) => p[o + c]), A = v.map((o) => p[o + a]);
      const jb0 = Math.max(0, Math.ceil((Math.min(...B) - origin[b]) / h - 0.5));
      const jb1 = Math.min(nb - 1, Math.floor((Math.max(...B) - origin[b]) / h - 0.5));
      const jc0 = Math.max(0, Math.ceil((Math.min(...C) - origin[c]) / h - 0.5));
      const jc1 = Math.min(nc - 1, Math.floor((Math.max(...C) - origin[c]) / h - 0.5));
      for (let jb = jb0; jb <= jb1; jb++) {
        const qb = origin[b] + (jb + 0.5) * h;
        for (let jc = jc0; jc <= jc1; jc++) {
          const qc = origin[c] + (jc + 0.5) * h;
          // coordenadas baricêntricas 2D no plano (b, c)
          const d = (B[1] - B[0]) * (C[2] - C[0]) - (B[2] - B[0]) * (C[1] - C[0]);
          if (Math.abs(d) < 1e-18) continue;
          const w1 = ((qb - B[0]) * (C[2] - C[0]) - (B[2] - B[0]) * (qc - C[0])) / d;
          const w2 = ((B[1] - B[0]) * (qc - C[0]) - (qb - B[0]) * (C[1] - C[0])) / d;
          const w0 = 1 - w1 - w2;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          columns[jb * nc + jc].push(w0 * A[0] + w1 * A[1] + w2 * A[2]);
        }
      }
    }
    const cell = [0, 0, 0];
    for (let jb = 0; jb < nb; jb++) for (let jc = 0; jc < nc; jc++) {
      const hits = columns[jb * nc + jc];
      if (hits.length === 0) continue;
      for (let ja = 0; ja < dims[a]; ja++) {
        const qa = origin[a] + (ja + 0.5) * h;
        let crossings = 0;
        for (const x of hits) if (x > qa) crossings++;
        if (crossings % 2 === 1) {
          cell[a] = ja; cell[b] = jb; cell[c] = jc;
          votes[cell[0] + nx * (cell[1] + ny * cell[2])]++;
        }
      }
    }
  }
  const active = [];
  for (let i = 0; i < votes.length; i++) if (votes[i] >= 2) active.push(i);
  return { h, origin, dims, active };
}

/**
 * Interior do envelope da pele: em cada coluna, tudo entre o primeiro e o último
 * cruzamento. A pele do modelo é uma casca fina (não um sólido), então a paridade
 * só preenche a espessura da malha; o envelope preenche a cavidade do abdômen.
 */
function voxelizeEnvelope(surface, h, grid) {
  const { lo, hi } = bbox(surface.positions);
  const origin = grid?.origin ?? lo.map((l) => l - h);
  const dims = grid?.dims ?? lo.map((l, k) => Math.ceil((hi[k] - l) / h) + 2);
  const [nx, ny, nz] = dims;
  const votes = new Uint8Array(nx * ny * nz);
  const p = surface.positions, idx = surface.indices;

  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, c = (a + 2) % 3;
    const nb = dims[b], nc = dims[c];
    const columns = Array.from({ length: nb * nc }, () => []);
    for (let t = 0; t < idx.length; t += 3) {
      const v = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
      const B = v.map((o) => p[o + b]), C = v.map((o) => p[o + c]), A = v.map((o) => p[o + a]);
      const jb0 = Math.max(0, Math.ceil((Math.min(...B) - origin[b]) / h - 0.5));
      const jb1 = Math.min(nb - 1, Math.floor((Math.max(...B) - origin[b]) / h - 0.5));
      const jc0 = Math.max(0, Math.ceil((Math.min(...C) - origin[c]) / h - 0.5));
      const jc1 = Math.min(nc - 1, Math.floor((Math.max(...C) - origin[c]) / h - 0.5));
      for (let jb = jb0; jb <= jb1; jb++) {
        const qb = origin[b] + (jb + 0.5) * h;
        for (let jc = jc0; jc <= jc1; jc++) {
          const qc = origin[c] + (jc + 0.5) * h;
          const d = (B[1] - B[0]) * (C[2] - C[0]) - (B[2] - B[0]) * (C[1] - C[0]);
          if (Math.abs(d) < 1e-18) continue;
          const w1 = ((qb - B[0]) * (C[2] - C[0]) - (B[2] - B[0]) * (qc - C[0])) / d;
          const w2 = ((B[1] - B[0]) * (qc - C[0]) - (qb - B[0]) * (C[1] - C[0])) / d;
          const w0 = 1 - w1 - w2;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          columns[jb * nc + jc].push(w0 * A[0] + w1 * A[1] + w2 * A[2]);
        }
      }
    }
    const cell = [0, 0, 0];
    for (let jb = 0; jb < nb; jb++) for (let jc = 0; jc < nc; jc++) {
      const hits = columns[jb * nc + jc];
      if (hits.length < 2) continue;
      let hLo = Infinity, hHi = -Infinity;
      for (const x of hits) { if (x < hLo) hLo = x; if (x > hHi) hHi = x; }
      for (let ja = 0; ja < dims[a]; ja++) {
        const qa = origin[a] + (ja + 0.5) * h;
        if (qa < hLo || qa > hHi) continue;
        cell[a] = ja; cell[b] = jb; cell[c] = jc;
        votes[cell[0] + nx * (cell[1] + ny * cell[2])]++;
      }
    }
  }
  const active = [];
  for (let i = 0; i < votes.length; i++) if (votes[i] >= 2) active.push(i);
  return { h, origin, dims, active };
}

function expandBbox(box, pad) {
  return {
    lo: box.lo.map((v, k) => v - pad[k]),
    hi: box.hi.map((v, k) => v + pad[k]),
  };
}

function unionBbox(boxes) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], b.lo[k]);
    hi[k] = Math.max(hi[k], b.hi[k]);
  }
  return { lo, hi };
}

function stamp(label, grid, regionId, destOrigin, destDims, h) {
  const [nx, ny, nz] = grid.dims;
  const [dnx, dny] = destDims;
  let n = 0;
  for (const cell of grid.active) {
    const i = cell % nx, j = Math.floor(cell / nx) % ny, k = Math.floor(cell / (nx * ny));
    const x = grid.origin[0] + (i + 0.5) * grid.h;
    const y = grid.origin[1] + (j + 0.5) * grid.h;
    const z = grid.origin[2] + (k + 0.5) * grid.h;
    const ui = Math.floor((x - destOrigin[0]) / h);
    const uj = Math.floor((y - destOrigin[1]) / h);
    const uk = Math.floor((z - destOrigin[2]) / h);
    if (ui < 0 || uj < 0 || uk < 0 || ui >= destDims[0] || uj >= destDims[1] || uk >= destDims[2]) continue;
    label[ui + dnx * (uj + dny * uk)] = regionId;
    n++;
  }
  return n;
}

/**
 * Distância 6-conectada até o exterior (célula vazia ou fora da grade).
 * Casca de pele: 1..skinBand; interior restante vira preenchimento.
 */
function labelSkinAndFill(label, dims, skinBand) {
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const dist = new Int16Array(n).fill(32767);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  const push = (c, d) => { if (d < dist[c]) { dist[c] = d; queue[tail++] = c; } };
  for (let c = 0; c < n; c++) if (label[c] === 0) push(c, 0);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) {
      const c = i + nx * (j + ny * k);
      if (label[c] !== 0) push(c, 1);
    }
  }
  while (head < tail) {
    const c = queue[head++];
    const d = dist[c] + 1;
    const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
    const nbs = [
      i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1,
      j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1,
      k > 0 ? c - nx * ny : -1, k < nz - 1 ? c + nx * ny : -1,
    ];
    for (const nb of nbs) {
      if (nb < 0 || label[nb] === 0) continue;
      if (d < dist[nb]) push(nb, d);
    }
  }
  for (let c = 0; c < n; c++) {
    if (label[c] === EMPTY) continue;
    if (label[c] === REGION.kidney_right || label[c] === REGION.kidney_left || label[c] === REGION.bladder) continue;
    label[c] = dist[c] <= skinBand ? REGION.skin : REGION.fill;
  }
}

function isOrgan(r) {
  return r === REGION.kidney_right || r === REGION.kidney_left || r === REGION.bladder;
}

function blockHasOrgan(label, dims, i0, j0, k0, i1, j1, k1) {
  const [nx, ny, nz] = dims;
  const ia = Math.max(0, i0), ib = Math.min(nx, i1);
  const ja = Math.max(0, j0), jb = Math.min(ny, j1);
  const ka = Math.max(0, k0), kb = Math.min(nz, k1);
  for (let k = ka; k < kb; k++) for (let j = ja; j < jb; j++) for (let i = ia; i < ib; i++) {
    if (isOrgan(label[i + nx * (j + ny * k)])) return true;
  }
  return false;
}

/**
 * Órgãos: cubos 2 mm. Interior longe dos órgãos: 8 mm (fill). Superfície e
 * transição 2:1: 4 mm (pele se a casca toca o exterior, fill senão). Cubos de
 * 4 mm podem absorver células vazias/fill da casca para alinhar; nunca sobrepõem órgão.
 */
function coarsen(label, dims) {
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const used = new Uint8Array(n);
  const cells = [];
  const idx = (i, j, k) => i + nx * (j + ny * k);

  // 8 mm fill: 4×4×4 só fill, sem órgão no halo de 1 célula (evita face 8 mm × 2 mm)
  for (let k = 0; k <= nz - 4; k += 4) for (let j = 0; j <= ny - 4; j += 4) for (let i = 0; i <= nx - 4; i += 4) {
    if (blockHasOrgan(label, dims, i - 1, j - 1, k - 1, i + 5, j + 5, k + 5)) continue;
    let ok = true;
    for (let zk = k; ok && zk < k + 4; zk++) for (let yj = j; ok && yj < j + 4; yj++) for (let xi = i; xi < i + 4; xi++) {
      const c = idx(xi, yj, zk);
      if (used[c] || label[c] !== REGION.fill) { ok = false; break; }
    }
    if (!ok) continue;
    for (let zk = k; zk < k + 4; zk++) for (let yj = j; yj < j + 4; yj++) for (let xi = i; xi < i + 4; xi++) used[idx(xi, yj, zk)] = 1;
    cells.push([i, j, k, 2, REGION.fill - 1]);
  }

  // 4 mm: 2×2×2 sem órgão; pele se alguma célula é pele ou o bloco toca o vazio
  for (let k = 0; k <= nz - 2; k += 2) for (let j = 0; j <= ny - 2; j += 2) for (let i = 0; i <= nx - 2; i += 2) {
    if (blockHasOrgan(label, dims, i, j, k, i + 2, j + 2, k + 2)) continue;
    let occ = 0, skin = 0, blocked = false;
    for (let zk = k; zk < k + 2; zk++) for (let yj = j; yj < j + 2; yj++) for (let xi = i; xi < i + 2; xi++) {
      const c = idx(xi, yj, zk);
      if (used[c]) { blocked = true; continue; }
      const r = label[c];
      if (r === EMPTY) continue;
      occ++;
      if (r === REGION.skin) skin++;
    }
    if (blocked || occ === 0) continue;
    const region = skin > 0 ? REGION.skin : REGION.fill;
    for (let zk = k; zk < k + 2; zk++) for (let yj = j; yj < j + 2; yj++) for (let xi = i; xi < i + 2; xi++) {
      const c = idx(xi, yj, zk);
      if (label[c] !== EMPTY) used[c] = 1;
    }
    cells.push([i, j, k, 1, region - 1]);
  }

  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = idx(i, j, k);
    if (!used[c] && label[c] !== EMPTY) cells.push([i, j, k, 0, label[c] - 1]);
  }
  return cells;
}

function countBy(cells) {
  const out = {};
  for (const [, , , level, region] of cells) {
    const key = `${REGIONS[region]}/L${level}`;
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

// ------------------------------------------------------------------ principal

await MeshoptSimplifier.ready;
console.log('Lendo', path.basename(SRC), '...');
const gltf = readGlb(SRC);

// Agrupa as primitivas por material
const byMaterial = new Map();
for (const mesh of gltf.json.meshes) for (const prim of mesh.primitives) {
  const mat = gltf.json.materials[prim.material].name;
  if (!ORGANS[mat]) continue;
  if (!byMaterial.has(mat)) byMaterial.set(mat, []);
  byMaterial.get(mat).push({ positions: readAccessor(gltf, prim.attributes.POSITION), indices: readAccessor(gltf, prim.indices) });
}

// Eixos do modelo (matriz da raiz do Sketchfab): local (x, y, z) -> mundo (y, z, x).
// Resultado: +X = caudal, +Y = dorsal, +Z = lateral (esquerda do gato). Unidades: mm -> m.
const organs = {};
for (const [mat, parts] of byMaterial) {
  const merged = merge(parts);
  const p = merged.positions;
  for (let i = 0; i < p.length; i += 3) {
    const [x, y, z] = [p[i], p[i + 1], p[i + 2]];
    p[i] = y; p[i + 1] = z; p[i + 2] = x;
  }
  organs[ORGANS[mat].id] = weld(p, merged.indices);
}

// Centraliza no centro da pele e converte para metros
const center = bbox(organs.skin.positions).center;
for (const m of Object.values(organs)) {
  const p = m.positions;
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) p[i + k] = (p[i + k] - center[k]) * 0.001;
}

// Rins: separa cascas externas (volume > 0) e associa cada casca interna ao rim mais próximo
const kidneyShells = components(organs.kidneys).map((m) => ({ mesh: m, volume: signedVolume(m), center: bbox(m.positions).center }));
const outer = kidneyShells.filter((s) => s.volume > 0);
const inner = kidneyShells.filter((s) => s.volume <= 0);
if (outer.length !== 2) throw new Error(`Esperava 2 cascas externas de rim, achei ${outer.length}`);
// Lado: +Z = esquerda do gato (o rim direito fica mais cranial, como na anatomia felina)
outer.sort((a, b) => a.center[2] - b.center[2]);
const kidneyIds = ['kidney_right', 'kidney_left'];

const display = {}; // id -> mesh de exibição
const organGrids = {}; // id -> grade fina (2 mm), para carimbar no volume unificado

outer.forEach((shell, i) => {
  const id = kidneyIds[i];
  const nearInner = inner.filter((s) => Math.hypot(...s.center.map((c, k) => c - shell.center[k])) < 0.03);
  display[id] = simplify(merge([shell.mesh, ...nearInner.map((s) => s.mesh)]), 16000);
  organGrids[id] = { ...voxelize(shell.mesh, H_ORGAN), volumeMl: shell.volume * 1e6 };
});

display.bladder = simplify(organs.bladder, 16000);
organGrids.bladder = {
  ...voxelize(organs.bladder, H_ORGAN),
  volumeMl: Math.abs(signedVolume(organs.bladder)) * 1e6,
  neck: openingCenter(organs.bladder),
};

for (const [mat, cfg] of Object.entries(ORGANS)) {
  if (cfg.id === 'kidneys' || cfg.id === 'bladder') continue;
  display[cfg.id] = simplify(organs[cfg.id], cfg.tris);
}

// Volume unificado: interior da pele ∩ bbox do abdômen, órgãos a 2 mm, fill a 8 mm, pele a 4 mm
const organBoxes = [
  bbox(display.kidney_right.positions),
  bbox(display.kidney_left.positions),
  bbox(display.bladder.positions),
];
const abdomen = expandBbox(unionBbox(organBoxes), ABDOMEN_PAD);
const origin = abdomen.lo.map((l) => l - H_ORGAN);
const dims = abdomen.lo.map((l, k) => Math.ceil((abdomen.hi[k] - l) / H_ORGAN) + 2)
  .map((d) => Math.ceil(d / FILL_STRIDE) * FILL_STRIDE);
console.log(`Voxelizando pele no abdômen ${dims.join('×')} @ ${H_ORGAN * 1000} mm ...`);
const skinGrid = voxelizeEnvelope(organs.skin, H_ORGAN, { origin, dims });
const label = new Uint8Array(dims[0] * dims[1] * dims[2]);
if (skinGrid.active.length === 0) {
  console.warn('Envelope da pele vazio; preenchendo o bbox do abdômen.');
  label.fill(REGION.fill);
} else {
  for (const c of skinGrid.active) label[c] = REGION.fill;
}
const organCounts = {};
for (const id of ['kidney_right', 'kidney_left', 'bladder']) {
  organCounts[id] = stamp(label, organGrids[id], REGION[id], origin, dims, H_ORGAN);
}
labelSkinAndFill(label, dims, SKIN_BAND_FINE);
const cells = coarsen(label, dims);
const volumes = {};
for (const [id, g] of Object.entries(organGrids)) volumes[id] = g.volumeMl;
let fillMl = 0, skinMl = 0;
for (const [, , , level, region] of cells) {
  const ml = ((H_ORGAN * (1 << level)) ** 3) * 1e6;
  if (region === REGION.fill - 1) fillMl += ml;
  if (region === REGION.skin - 1) skinMl += ml;
}
volumes.fill = fillMl;
volumes.skin = skinMl;

const physics = {
  h0: H_ORGAN,
  origin,
  dims,
  regions: REGIONS,
  cells,
  neck: organGrids.bladder.neck,
  volumes,
};

// ------------------------------------------------------------------- escrita

fs.mkdirSync(OUT_DIR, { recursive: true });
const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene('cat');
let totalTris = 0;
for (const [id, m] of Object.entries(display)) {
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(m.positions).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(vertexNormals(m.positions, m.indices)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(m.indices).setBuffer(buffer));
  scene.addChild(doc.createNode(id).setMesh(doc.createMesh(id).addPrimitive(prim)));
  totalTris += m.indices.length / 3;
  console.log(`  ${id.padEnd(14)} ${String(m.indices.length / 3).padStart(6)} triângulos`);
}
doc.getRoot().getAsset().extras = {
  source: 'Normal Feline Anatomy - Digestive System, by Pixelbeaker (CC-BY-4.0)',
  url: 'https://sketchfab.com/3d-models/normal-feline-anatomy-digestive-system-ab92a2a9d9024447b0ed4c080ad17106',
};
const glb = await new NodeIO().writeBinary(doc);
fs.writeFileSync(path.join(OUT_DIR, 'cat.glb'), glb);
fs.writeFileSync(path.join(OUT_DIR, 'physics.json'), JSON.stringify(physics));

console.log(`cat.glb: ${(glb.byteLength / 1e6).toFixed(1)} MB, ${totalTris} triângulos`);
console.log(`física unificada: grade ${dims.join('×')} h0=${H_ORGAN}, ${cells.length} células`);
console.log(`  órgãos carimbados:`, organCounts);
console.log(`  por região/nível:`, countBy(cells));
for (const [id, ml] of Object.entries(volumes))
  console.log(`  volume ${id.padEnd(13)} ${ml.toFixed(1)} mL`);
