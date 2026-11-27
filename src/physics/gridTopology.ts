/**
 * Malha de física a partir de uma grade de voxels de tamanho misto: cada célula
 * ativa (cubo de lado h0·2^level) vira 6 tetraedros de Freudenthal. Em faces 2:1,
 * nós pendurados (meio de aresta / centro de face) são escravos dos cantos grossos.
 */

export const REGIONS = ['kidney_right', 'kidney_left', 'bladder', 'fill', 'skin'] as const;
export type RegionName = (typeof REGIONS)[number];

export const REGION = {
  kidney_right: 0,
  kidney_left: 1,
  bladder: 2,
  fill: 3,
  skin: 4,
} as const;

export function strideOf(level: number): number {
  return 1 << level;
}

export interface GridData {
  h0: number;
  origin: [number, number, number];
  dims: [number, number, number];
  regions?: string[];
  /** [i, j, k, level, regionIndex] no canto mínimo da grade fina. */
  cells: Array<[number, number, number, number, number]>;
  neck?: [number, number, number] | null;
  volumes?: Record<string, number>;
  /** Cortes do tronco: nós com X fora de full, ou Y abaixo de legY, ficam presos. */
  wrap?: { full: [number, number]; ramp: number; legY: number };
}

export interface HangingNode {
  node: number;
  nMasters: number;
  masters: [number, number, number, number];
  weights: [number, number, number, number];
}

export interface Topology {
  h0: number;
  /** Alias de h0 (espaçamento fino). */
  h: number;
  contactH: number;
  maxH: number;
  origin: [number, number, number];
  dims: [number, number, number];
  nodeCount: number;
  /** Posições de repouso dos nós (3 por nó), em metros. */
  rest: Float64Array;
  /** Índice linear da célula fina → índice da célula ativa, ou -1. */
  cellToActive: Int32Array;
  /** Índice linear da célula fina → célula ativa mais próxima. */
  nearestActive: Int32Array;
  /** Índice linear fino do canto mínimo de cada célula ativa. */
  activeCells: Int32Array;
  cellLevel: Uint8Array;
  cellRegion: Uint8Array;
  /** 8 nós por célula ativa; canto (dx, dy, dz) no índice dx | dy<<1 | dz<<2. */
  cellCorners: Int32Array;
  springA: Uint32Array;
  springB: Uint32Array;
  /** 4 nós por tetraedro. */
  tets: Uint32Array;
  tetRegion: Uint8Array;
  tetH: Float32Array;
  /** Faces de contorno do volume (3 nós cada), com normal para fora. */
  boundaryFaces: Uint32Array;
  surfaceNodes: Uint32Array;
  /** Faces da bexiga (não compartilhadas com outro tet da bexiga). */
  bladderFaces: Uint32Array;
  hanging: HangingNode[];
  isHanging: Uint8Array;
  nodeRegion: Uint8Array;
  nodeH: Float32Array;
}

/** Ordens dos eixos dos 6 tetraedros de Freudenthal (caminho do canto 000 ao 111). */
export const FREUDENTHAL: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
];

/** Cantos do tetraedro de Freudenthal para uma ordem de eixos. */
export function freudenthalCorners(perm: readonly [number, number, number]): [number, number, number, number] {
  const c1 = 1 << perm[0];
  const c2 = c1 | (1 << perm[1]);
  return [0, c1, c2, 7];
}

const REGION_PRIORITY = [3, 3, 3, 0, 1]; // órgão > pele > preenchimento

export function buildTopology(grid: GridData): Topology {
  const { h0, origin, dims, cells } = grid;
  const [nx, ny, nz] = dims;
  const px = nx + 1, py = ny + 1;
  const cellCount = nx * ny * nz;

  const cellToActive = new Int32Array(cellCount).fill(-1);
  const activeCells = new Int32Array(cells.length);
  const cellLevel = new Uint8Array(cells.length);
  const cellRegion = new Uint8Array(cells.length);
  let maxH = h0, contactH = h0 * 2;
  for (let a = 0; a < cells.length; a++) {
    const [i, j, k, level, region] = cells[a];
    const s = strideOf(level);
    activeCells[a] = i + nx * (j + ny * k);
    cellLevel[a] = level;
    cellRegion[a] = region;
    const h = h0 * s;
    if (h > maxH) maxH = h;
    if (region === REGION.skin) contactH = h;
    for (let zk = 0; zk < s; zk++) for (let yj = 0; yj < s; yj++) for (let xi = 0; xi < s; xi++) {
      const fi = i + xi, fj = j + yj, fk = k + zk;
      if (fi >= nx || fj >= ny || fk >= nz) continue;
      cellToActive[fi + nx * (fj + ny * fk)] = a;
    }
  }

  const pointToNode = new Map<number, number>();
  const restList: number[] = [];
  const cellCorners = new Int32Array(cells.length * 8);
  const nodeBestH: number[] = [];

  const pointKey = (gi: number, gj: number, gk: number) => gi + px * (gj + py * gk);
  const cornerNode = (gi: number, gj: number, gk: number, h: number): number => {
    const key = pointKey(gi, gj, gk);
    let node = pointToNode.get(key);
    if (node === undefined) {
      node = restList.length / 3;
      pointToNode.set(key, node);
      restList.push(origin[0] + gi * h0, origin[1] + gj * h0, origin[2] + gk * h0);
      nodeBestH[node] = h;
    } else if (h < nodeBestH[node]) nodeBestH[node] = h;
    return node;
  };

  const nodeRegionDraft: number[] = [];
  for (let a = 0; a < cells.length; a++) {
    const [i, j, k, level, region] = cells[a];
    const s = strideOf(level);
    const h = h0 * s;
    for (let c = 0; c < 8; c++) {
      const gi = i + (c & 1) * s, gj = j + ((c >> 1) & 1) * s, gk = k + ((c >> 2) & 1) * s;
      const node = cornerNode(gi, gj, gk, h);
      cellCorners[a * 8 + c] = node;
      if (nodeRegionDraft[node] === undefined
        || REGION_PRIORITY[region] > REGION_PRIORITY[nodeRegionDraft[node]]
        || (REGION_PRIORITY[region] === REGION_PRIORITY[nodeRegionDraft[node]] && h < (nodeBestH[node] ?? h))) {
        nodeRegionDraft[node] = region;
      }
    }
  }
  const rest = Float64Array.from(restList);
  const nodeCount = rest.length / 3;
  const nodeRegion = new Uint8Array(nodeCount);
  const nodeH = new Float32Array(nodeCount);
  for (let n = 0; n < nodeCount; n++) {
    nodeRegion[n] = nodeRegionDraft[n] ?? REGION.fill;
    nodeH[n] = nodeBestH[n] ?? h0;
  }

  const tets: number[] = [];
  const tetRegion: number[] = [];
  const tetH: number[] = [];
  const springKeys = new Set<number>();
  const springA: number[] = [];
  const springB: number[] = [];
  const faceCount = new Map<string, { count: number; face: [number, number, number]; opposite: number; region: number }>();
  const bladderFaceCount = new Map<string, { count: number; face: [number, number, number]; opposite: number }>();
  const addSpring = (u: number, w: number) => {
    const lo = Math.min(u, w), hi = Math.max(u, w);
    const key = lo * nodeCount + hi;
    if (springKeys.has(key)) return;
    springKeys.add(key);
    springA.push(lo);
    springB.push(hi);
  };
  for (let a = 0; a < cells.length; a++) {
    const region = cellRegion[a];
    const h = h0 * strideOf(cellLevel[a]);
    for (const perm of FREUDENTHAL) {
      const t = freudenthalCorners(perm).map((c) => cellCorners[a * 8 + c]);
      if (signedTetVolume(rest, t) < 0) [t[2], t[3]] = [t[3], t[2]];
      tets.push(...t);
      tetRegion.push(region);
      tetH.push(h);
      for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) addSpring(t[p], t[q]);
      for (let opp = 0; opp < 4; opp++) {
        const face = t.filter((_, idx) => idx !== opp) as [number, number, number];
        const key = [...face].sort((u, w) => u - w).join(',');
        const entry = faceCount.get(key);
        if (entry) entry.count++;
        else faceCount.set(key, { count: 1, face, opposite: t[opp], region });
        if (region === REGION.bladder) {
          const b = bladderFaceCount.get(key);
          if (b) b.count++;
          else bladderFaceCount.set(key, { count: 1, face, opposite: t[opp] });
        }
      }
    }
  }

  const boundary: number[] = [];
  const surface = new Set<number>();
  for (const { count, face, opposite } of faceCount.values()) {
    if (count !== 1) continue;
    pushOrientedFace(rest, face, opposite, boundary);
    surface.add(face[0]); surface.add(face[1]); surface.add(face[2]);
  }

  const bladderFaces: number[] = [];
  for (const { count, face, opposite } of bladderFaceCount.values()) {
    if (count !== 1) continue;
    pushOrientedFace(rest, face, opposite, bladderFaces);
  }

  const hanging = buildHangingNodes(cells, cellCorners, pointToNode, px, py);
  const isHanging = new Uint8Array(nodeCount);
  for (const h of hanging) isHanging[h.node] = 1;

  return {
    h0, h: h0, contactH, maxH, origin, dims, nodeCount, rest,
    cellToActive,
    nearestActive: nearestActiveCells(dims, cellToActive),
    activeCells,
    cellLevel,
    cellRegion,
    cellCorners,
    springA: Uint32Array.from(springA),
    springB: Uint32Array.from(springB),
    tets: Uint32Array.from(tets),
    tetRegion: Uint8Array.from(tetRegion),
    tetH: Float32Array.from(tetH),
    boundaryFaces: Uint32Array.from(boundary),
    surfaceNodes: Uint32Array.from(surface),
    bladderFaces: Uint32Array.from(bladderFaces),
    hanging,
    isHanging,
    nodeRegion,
    nodeH,
  };
}

function pushOrientedFace(
  rest: Float64Array,
  face: [number, number, number],
  opposite: number,
  out: number[],
): void {
  const [f0, f1, f2] = face;
  const ux = rest[f1 * 3] - rest[f0 * 3], uy = rest[f1 * 3 + 1] - rest[f0 * 3 + 1], uz = rest[f1 * 3 + 2] - rest[f0 * 3 + 2];
  const vx = rest[f2 * 3] - rest[f0 * 3], vy = rest[f2 * 3 + 1] - rest[f0 * 3 + 1], vz = rest[f2 * 3 + 2] - rest[f0 * 3 + 2];
  const nx_ = uy * vz - uz * vy, ny_ = uz * vx - ux * vz, nz_ = ux * vy - uy * vx;
  const dx = rest[f0 * 3] - rest[opposite * 3], dy = rest[f0 * 3 + 1] - rest[opposite * 3 + 1], dz = rest[f0 * 3 + 2] - rest[opposite * 3 + 2];
  if (nx_ * dx + ny_ * dy + nz_ * dz >= 0) out.push(f0, f1, f2);
  else out.push(f0, f2, f1);
}

const FACE_CORNERS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 2, 4, 6], [1, 3, 5, 7], // x = 0, x = 1
  [0, 1, 4, 5], [2, 3, 6, 7], // y = 0, y = 1
  [0, 1, 2, 3], [4, 5, 6, 7], // z = 0, z = 1
];

function buildHangingNodes(
  cells: Array<[number, number, number, number, number]>,
  cellCorners: Int32Array,
  pointToNode: Map<number, number>,
  px: number,
  py: number,
): HangingNode[] {
  const byNode = new Map<number, HangingNode>();
  const order = cells.map((_, a) => a).sort((a, b) => cells[b][3] - cells[a][3]);
  const pointKey = (gi: number, gj: number, gk: number) => gi + px * (gj + py * gk);
  for (const a of order) {
    const [i, j, k, level] = cells[a];
    const s = strideOf(level);
    if (s < 2) continue;
    const hs = s / 2;
    const corners = (c: number) => cellCorners[a * 8 + c];
    const gridOf = (c: number): [number, number, number] => [
      i + (c & 1) * s,
      j + ((c >> 1) & 1) * s,
      k + ((c >> 2) & 1) * s,
    ];
    for (const fc of FACE_CORNERS) {
      const g = fc.map(gridOf);
      const nodes = fc.map(corners);
      // 4 arestas do quad
      const edges: Array<[number, number]> = [[0, 1], [0, 2], [1, 3], [2, 3]];
      for (const [p, q] of edges) {
        const gi = (g[p][0] + g[q][0]) / 2, gj = (g[p][1] + g[q][1]) / 2, gk = (g[p][2] + g[q][2]) / 2;
        if (gi % hs !== 0 || gj % hs !== 0 || gk % hs !== 0) continue;
        const slave = pointToNode.get(pointKey(gi, gj, gk));
        if (slave === undefined || slave === nodes[p] || slave === nodes[q]) continue;
        if (!byNode.has(slave)) {
          byNode.set(slave, {
            node: slave, nMasters: 2,
            masters: [nodes[p], nodes[q], nodes[p], nodes[q]],
            weights: [0.5, 0.5, 0, 0],
          });
        }
      }
      const cgi = (g[0][0] + g[1][0] + g[2][0] + g[3][0]) / 4;
      const cgj = (g[0][1] + g[1][1] + g[2][1] + g[3][1]) / 4;
      const cgk = (g[0][2] + g[1][2] + g[2][2] + g[3][2]) / 4;
      const center = pointToNode.get(pointKey(cgi, cgj, cgk));
      if (center === undefined || nodes.includes(center)) continue;
      if (!byNode.has(center)) {
        byNode.set(center, {
          node: center, nMasters: 4,
          masters: [nodes[0], nodes[1], nodes[2], nodes[3]],
          weights: [0.25, 0.25, 0.25, 0.25],
        });
      }
    }
  }
  return [...byNode.values()];
}

/** Busca em largura a partir de todas as células ativas: célula ativa mais próxima de cada célula. */
function nearestActiveCells(dims: [number, number, number], cellToActive: Int32Array): Int32Array {
  const [nx, ny, nz] = dims;
  const nearest = new Int32Array(cellToActive.length).fill(-1);
  const queue = new Int32Array(cellToActive.length);
  let head = 0, tail = 0;
  for (let c = 0; c < cellToActive.length; c++) {
    if (cellToActive[c] >= 0) { nearest[c] = cellToActive[c]; queue[tail++] = c; }
  }
  while (head < tail) {
    const c = queue[head++];
    const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
    const neighbours = [
      i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1,
      j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1,
      k > 0 ? c - nx * ny : -1, k < nz - 1 ? c + nx * ny : -1,
    ];
    for (const nb of neighbours) {
      if (nb < 0 || nearest[nb] >= 0) continue;
      nearest[nb] = nearest[c];
      queue[tail++] = nb;
    }
  }
  return nearest;
}

function signedTetVolume(p: Float64Array, t: number[]): number {
  const [i0, i1, i2, i3] = t.map((n) => n * 3);
  const ax = p[i1] - p[i0], ay = p[i1 + 1] - p[i0 + 1], az = p[i1 + 2] - p[i0 + 2];
  const bx = p[i2] - p[i0], by = p[i2 + 1] - p[i0 + 1], bz = p[i2 + 2] - p[i0 + 2];
  const cx = p[i3] - p[i0], cy = p[i3 + 1] - p[i0 + 1], cz = p[i3 + 2] - p[i0 + 2];
  return (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
}
