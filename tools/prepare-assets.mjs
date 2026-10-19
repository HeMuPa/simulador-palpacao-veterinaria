// Converte o modelo do Sketchfab (71 MB) em um GLB leve com um mesh por órgão
// e gera as grades de física (voxels) dos rins e da bexiga.
//
// Uso: npm run assets
//
// Saídas:
//   public/assets/cat.glb       meshes de exibição (metros, eixo +Y = dorsal)
//   public/assets/physics.json  grades de física dos órgãos deformáveis

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { MeshoptSimplifier } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'referencias', 'normal_feline_anatomy_-_digestive_system.glb');
const OUT_DIR = path.join(ROOT, 'public', 'assets');

const GRID_SPACING = 0.0020; // m, espaçamento da grade de física (2,0 mm)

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
function voxelize(surface, h) {
  const { lo, hi } = bbox(surface.positions);
  const origin = lo.map((l) => l - h);
  const dims = lo.map((l, k) => Math.ceil((hi[k] - l) / h) + 2);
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
const physics = {}; // id -> grade

outer.forEach((shell, i) => {
  const id = kidneyIds[i];
  const nearInner = inner.filter((s) => Math.hypot(...s.center.map((c, k) => c - shell.center[k])) < 0.03);
  display[id] = simplify(merge([shell.mesh, ...nearInner.map((s) => s.mesh)]), 16000);
  physics[id] = { ...voxelize(shell.mesh, GRID_SPACING), volumeMl: shell.volume * 1e6 };
});

display.bladder = simplify(organs.bladder, 16000);
physics.bladder = {
  ...voxelize(organs.bladder, GRID_SPACING),
  volumeMl: Math.abs(signedVolume(organs.bladder)) * 1e6,
  neck: openingCenter(organs.bladder),
};

for (const [mat, cfg] of Object.entries(ORGANS)) {
  if (cfg.id === 'kidneys' || cfg.id === 'bladder') continue;
  display[cfg.id] = simplify(organs[cfg.id], cfg.tris);
}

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
for (const [id, g] of Object.entries(physics))
  console.log(`  física ${id.padEnd(13)} grade ${g.dims.join('×')}, ${g.active.length} células ativas, volume ${g.volumeMl.toFixed(1)} mL`);
