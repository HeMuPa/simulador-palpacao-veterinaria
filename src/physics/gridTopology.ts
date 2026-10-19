/**
 * Malha de física a partir de uma grade de voxels: cada célula ativa (cubo de
 * lado h) vira 6 tetraedros (decomposição de Freudenthal, a mesma do cubo do
 * artigo: 216 células × 6 = 1296 tetraedros). As molas são as arestas dos tetraedros.
 */

export interface GridData {
  h: number;
  origin: [number, number, number];
  dims: [number, number, number];
  active: number[];
  volumeMl: number;
  neck?: [number, number, number] | null;
}

export interface Topology {
  h: number;
  origin: [number, number, number];
  dims: [number, number, number];
  nodeCount: number;
  /** Posições de repouso dos nós (3 por nó), em metros. */
  rest: Float64Array;
  /** Índice linear da célula -> índice da célula ativa, ou -1. */
  cellToActive: Int32Array;
  /** Índice linear da célula -> célula ativa mais próxima (para pontos fora do volume). */
  nearestActive: Int32Array;
  /** Índice linear de cada célula ativa. */
  activeCells: Int32Array;
  /** 8 nós por célula ativa; canto (dx, dy, dz) no índice dx | dy<<1 | dz<<2. */
  cellCorners: Int32Array;
  springA: Uint32Array;
  springB: Uint32Array;
  /** 4 nós por tetraedro. */
  tets: Uint32Array;
  /** Faces de contorno (3 nós cada), com normal para fora. */
  boundaryFaces: Uint32Array;
  surfaceNodes: Uint32Array;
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

export function buildTopology(grid: GridData): Topology {
  const { h, origin, dims } = grid;
  const [nx, ny, nz] = dims;
  const px = nx + 1, py = ny + 1;
  const cellCount = nx * ny * nz;

  const cellToActive = new Int32Array(cellCount).fill(-1);
  const activeCells = Int32Array.from(grid.active);
  activeCells.forEach((cell, a) => { cellToActive[cell] = a; });

  // Nós: pontos da grade usados por alguma célula ativa
  const pointToNode = new Map<number, number>();
  const restList: number[] = [];
  const cellCorners = new Int32Array(activeCells.length * 8);
  for (let a = 0; a < activeCells.length; a++) {
    const cell = activeCells[a];
    const i = cell % nx, j = Math.floor(cell / nx) % ny, k = Math.floor(cell / (nx * ny));
    for (let c = 0; c < 8; c++) {
      const gi = i + (c & 1), gj = j + ((c >> 1) & 1), gk = k + ((c >> 2) & 1);
      const key = gi + px * (gj + py * gk);
      let node = pointToNode.get(key);
      if (node === undefined) {
        node = restList.length / 3;
        pointToNode.set(key, node);
        restList.push(origin[0] + gi * h, origin[1] + gj * h, origin[2] + gk * h);
      }
      cellCorners[a * 8 + c] = node;
    }
  }
  const rest = Float64Array.from(restList);
  const nodeCount = rest.length / 3;

  // Tetraedros, molas (arestas únicas) e faces
  const tets: number[] = [];
  const springKeys = new Set<number>();
  const springA: number[] = [];
  const springB: number[] = [];
  const faceCount = new Map<string, { count: number; face: [number, number, number]; opposite: number }>();
  const addSpring = (u: number, w: number) => {
    const lo = Math.min(u, w), hi = Math.max(u, w);
    const key = lo * nodeCount + hi;
    if (springKeys.has(key)) return;
    springKeys.add(key);
    springA.push(lo);
    springB.push(hi);
  };
  for (let a = 0; a < activeCells.length; a++) {
    for (const perm of FREUDENTHAL) {
      const t = freudenthalCorners(perm).map((c) => cellCorners[a * 8 + c]);
      // permutações ímpares invertem a orientação: troca dois vértices para volume > 0
      if (signedTetVolume(rest, t) < 0) [t[2], t[3]] = [t[3], t[2]];
      tets.push(...t);
      for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) addSpring(t[p], t[q]);
      for (let opp = 0; opp < 4; opp++) {
        const face = t.filter((_, idx) => idx !== opp) as [number, number, number];
        const key = [...face].sort((u, w) => u - w).join(',');
        const entry = faceCount.get(key);
        if (entry) entry.count++;
        else faceCount.set(key, { count: 1, face, opposite: t[opp] });
      }
    }
  }

  // Faces de contorno, orientadas para fora (longe do vértice oposto)
  const boundary: number[] = [];
  const surface = new Set<number>();
  for (const { count, face, opposite } of faceCount.values()) {
    if (count !== 1) continue;
    const [f0, f1, f2] = face;
    const ux = rest[f1 * 3] - rest[f0 * 3], uy = rest[f1 * 3 + 1] - rest[f0 * 3 + 1], uz = rest[f1 * 3 + 2] - rest[f0 * 3 + 2];
    const vx = rest[f2 * 3] - rest[f0 * 3], vy = rest[f2 * 3 + 1] - rest[f0 * 3 + 1], vz = rest[f2 * 3 + 2] - rest[f0 * 3 + 2];
    const nx_ = uy * vz - uz * vy, ny_ = uz * vx - ux * vz, nz_ = ux * vy - uy * vx;
    const dx = rest[f0 * 3] - rest[opposite * 3], dy = rest[f0 * 3 + 1] - rest[opposite * 3 + 1], dz = rest[f0 * 3 + 2] - rest[opposite * 3 + 2];
    if (nx_ * dx + ny_ * dy + nz_ * dz >= 0) boundary.push(f0, f1, f2);
    else boundary.push(f0, f2, f1);
    surface.add(f0); surface.add(f1); surface.add(f2);
  }

  return {
    h, origin, dims, nodeCount, rest,
    cellToActive,
    nearestActive: nearestActiveCells(dims, cellToActive),
    activeCells,
    cellCorners,
    springA: Uint32Array.from(springA),
    springB: Uint32Array.from(springB),
    tets: Uint32Array.from(tets),
    boundaryFaces: Uint32Array.from(boundary),
    surfaceNodes: Uint32Array.from(surface),
  };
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
