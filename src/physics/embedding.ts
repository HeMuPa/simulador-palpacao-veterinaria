import { freudenthalCorners, strideOf, type Topology } from './gridTopology';

/**
 * Liga cada vértice do mesh de exibição a um tetraedro da malha de física, com 4
 * pesos baricêntricos. A cada quadro: p = Σ w_k · x_k.
 *
 * Na grade de Freudenthal o tetraedro que contém um ponto sai direto da ordem das
 * suas coordenadas fracionárias dentro do cubo (a ≥ b ≥ c), com pesos
 * (1 − a, a − b, b − c, c). Vértices fora do volume (ex.: cabeça da pele) ficam
 * na pose de bind. Cubos mistos: a fração é relativa ao canto mínimo e ao stride
 * 2^level da célula.
 */
export class Embedding {
  readonly vertexCount: number;
  readonly nodes: Int32Array;
  readonly weights: Float32Array;
  /** Vértices fora do volume (cabeça/membros da pele) ficam na pose de bind. */
  private readonly bind: Float32Array;

  constructor(topo: Topology, positions: ArrayLike<number>) {
    const { h0, origin, dims } = topo;
    const [nx, ny, nz] = dims;
    this.vertexCount = positions.length / 3;
    this.nodes = new Int32Array(this.vertexCount * 4);
    this.weights = new Float32Array(this.vertexCount * 4);
    this.bind = Float32Array.from(positions);
    const frac = [0, 0, 0];
    for (let v = 0; v < this.vertexCount; v++) {
      const g = [0, 1, 2].map((c) => (positions[v * 3 + c] - origin[c]) / h0);
      const outside = g[0] < 0 || g[1] < 0 || g[2] < 0 || g[0] >= nx || g[1] >= ny || g[2] >= nz;
      const ci = Math.min(nx - 1, Math.max(0, Math.floor(g[0])));
      const cj = Math.min(ny - 1, Math.max(0, Math.floor(g[1])));
      const ck = Math.min(nz - 1, Math.max(0, Math.floor(g[2])));
      const cell = ci + nx * (cj + ny * ck);
      let a = topo.cellToActive[cell];
      if (outside || a < 0) {
        this.nodes[v * 4] = -1;
        continue;
      }
      const ac = topo.activeCells[a];
      const s = strideOf(topo.cellLevel[a]);
      const ai = ac % nx, aj = Math.floor(ac / nx) % ny, ak = Math.floor(ac / (nx * ny));
      frac[0] = (g[0] - ai) / s; frac[1] = (g[1] - aj) / s; frac[2] = (g[2] - ak) / s;
      const perm = [0, 1, 2].sort((p, q) => frac[q] - frac[p]) as [number, number, number];
      const [fa, fb, fc] = [frac[perm[0]], frac[perm[1]], frac[perm[2]]];
      const corners = freudenthalCorners(perm);
      const w = [1 - fa, fa - fb, fb - fc, fc];
      for (let k = 0; k < 4; k++) {
        this.nodes[v * 4 + k] = topo.cellCorners[a * 8 + corners[k]];
        this.weights[v * 4 + k] = w[k];
      }
    }
  }

  /** Posições deformadas dos vértices a partir das posições dos nós. */
  apply(x: Float64Array, out: Float32Array): void {
    const { nodes, weights, bind } = this;
    for (let v = 0; v < this.vertexCount; v++) {
      if (nodes[v * 4] < 0) {
        out[v * 3] = bind[v * 3]; out[v * 3 + 1] = bind[v * 3 + 1]; out[v * 3 + 2] = bind[v * 3 + 2];
        continue;
      }
      let px = 0, py = 0, pz = 0;
      for (let k = 0; k < 4; k++) {
        const n = nodes[v * 4 + k] * 3, w = weights[v * 4 + k];
        px += w * x[n]; py += w * x[n + 1]; pz += w * x[n + 2];
      }
      out[v * 3] = px; out[v * 3 + 1] = py; out[v * 3 + 2] = pz;
    }
  }

  /** Interpola um valor escalar por nó (ex.: deformação) para os vértices. */
  interpolate(values: Float32Array, out: Float32Array): void {
    const { nodes, weights } = this;
    for (let v = 0; v < this.vertexCount; v++) {
      if (nodes[v * 4] < 0) { out[v] = 0; continue; }
      let s = 0;
      for (let k = 0; k < 4; k++) s += weights[v * 4 + k] * values[nodes[v * 4 + k]];
      out[v] = s;
    }
  }
}
