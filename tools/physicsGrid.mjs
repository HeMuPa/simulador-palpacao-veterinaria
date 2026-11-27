/** Grade de física compartilhada: voxelização, envelope, rótulos e coarsen. */

export const H_ORGAN = 0.006; // m, rins e bexiga (nível 0)
export const H_SKIN = H_ORGAN * 2;  // m, casca externa (nível 1)
export const H_FILL = H_ORGAN * 4;  // m, preenchimento do abdômen (nível 2)
export const SKIN_BAND_FINE = Math.round(H_SKIN / H_ORGAN); // 2 células finas
export const FILL_STRIDE = Math.round(H_FILL / H_ORGAN);    // 4
export const ABDOMEN_PAD = [0.02, 0.035, 0.018]; // m além da união dos órgãos

/** Rótulos na grade fina: 0 = vazio. Os ids gravados em physics.json são estes menos 1. */
export const EMPTY = 0;
export const REGIONS = ['kidney_right', 'kidney_left', 'bladder', 'fill', 'skin'];
export const REGION = {
  kidney_right: 1,
  kidney_left: 2,
  bladder: 3,
  fill: 4,
  skin: 5,
};

export function signedVolume(mesh) {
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

export function bbox(positions) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], positions[i + k]); hi[k] = Math.max(hi[k], positions[i + k]); }
  return { lo, hi, center: lo.map((l, k) => (l + hi[k]) / 2) };
}

export function expandBbox(box, pad) {
  return {
    lo: box.lo.map((v, k) => v - pad[k]),
    hi: box.hi.map((v, k) => v + pad[k]),
  };
}

export function unionBbox(boxes) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], b.lo[k]);
    hi[k] = Math.max(hi[k], b.hi[k]);
  }
  return { lo, hi };
}

/** Origem e dims alinhados ao stride de fill, com 1 célula de folga em cada lado. */
export function gridFromBox(box, h = H_ORGAN) {
  const origin = box.lo.map((l) => l - h);
  const dims = box.lo.map((l, k) => Math.ceil((box.hi[k] - l) / h) + 2)
    .map((d) => Math.ceil(d / FILL_STRIDE) * FILL_STRIDE);
  return { origin, dims };
}

/**
 * Marca as células de uma grade regular cujo centro está dentro da superfície.
 * Teste dentro/fora por paridade de cruzamentos de raios nos 3 eixos (voto da
 * maioria), o que tolera pequenas aberturas como o colo da bexiga.
 */
export function voxelize(surface, h, grid) {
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
 * Interior do envelope: em cada coluna, tudo entre o primeiro e o último
 * cruzamento. Casca fina (pele/gato) não preenche a cavidade com paridade.
 */
export function voxelizeEnvelope(surface, h, grid) {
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

export function stamp(label, grid, regionId, destOrigin, destDims, h) {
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
export function labelSkinAndFill(label, dims, skinBand) {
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
 * transição 2:1: 4 mm (pele se a casca toca o exterior, fill senão).
 */
export function coarsen(label, dims) {
  const [nx, ny, nz] = dims;
  const n = nx * ny * nz;
  const used = new Uint8Array(n);
  const cells = [];
  const idx = (i, j, k) => i + nx * (j + ny * k);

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

export function countBy(cells) {
  const out = {};
  for (const [, , , level, region] of cells) {
    const key = `${REGIONS[region]}/L${level}`;
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

/** Centro das arestas de borda (abertura do mesh), ou null se o mesh é fechado. */
export function openingCenter(mesh) {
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

/**
 * Volume unificado: envelope → fill, órgãos carimbados, casca de pele, coarsen.
 * `organGrids` tem kidney_right, kidney_left, bladder (cada um com active/origin/dims/h/volumeMl).
 */
export function buildPhysics({ envelope, origin, dims, organGrids, neck = null, wrap = null }) {
  const label = new Uint8Array(dims[0] * dims[1] * dims[2]);
  if (envelope.active.length === 0) {
    console.warn('Envelope vazio; preenchendo o bbox do abdômen.');
    label.fill(REGION.fill);
  } else {
    for (const c of envelope.active) label[c] = REGION.fill;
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
    neck,
    volumes,
  };
  if (wrap) physics.wrap = wrap;
  return { physics, organCounts, cells };
}
