import type { P3 } from './handPose';

/** Células da grade ao longo do maior lado da projeção do gato. */
const GRID_CELLS = 160;

const dot = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * Onde cada raio paralelo à direção da vista entra e sai de uma malha (o gato), para
 * impedir que a mão o atravesse. Como todos os raios têm a mesma direção F, os triângulos
 * são projetados no plano da tela (eixos R, U) e guardados numa grade 2D: cada consulta
 * testa só os triângulos da célula do ponto. A grade é refeita quando a vista muda.
 * Profundidades são medidas ao longo de F (w = p · F).
 */
export class ViewDepthField {
  private readonly pos: Float32Array;
  private readonly idx: Uint32Array;
  private readonly u: Float32Array;
  private readonly v: Float32Array;
  private readonly w: Float32Array;
  private R: P3 = { x: NaN, y: NaN, z: NaN };
  private U: P3 = { x: NaN, y: NaN, z: NaN };
  private F: P3 = { x: NaN, y: NaN, z: NaN };
  private u0 = 0;
  private v0 = 0;
  private cell = 1;
  private nu = 0;
  private nv = 0;
  private cellStart = new Uint32Array(1);
  private cellTris = new Uint32Array(0);
  /** Faixa de células de cada triângulo (i0, i1, j0, j1), reaproveitada entre as passadas. */
  private readonly ranges: Int32Array;

  /** positions/indices no mesmo referencial (mundo) dos pontos consultados. */
  constructor(positions: Float32Array, indices: ArrayLike<number>) {
    this.pos = positions;
    this.idx = Uint32Array.from(indices);
    const n = positions.length / 3;
    this.u = new Float32Array(n);
    this.v = new Float32Array(n);
    this.w = new Float32Array(n);
    this.ranges = new Int32Array((this.idx.length / 3) * 4);
  }

  /** Define a vista (R, U, F ortonormais); refaz a grade se ela mudou. */
  setView(R: P3, U: P3, F: P3): void {
    if (dot(R, this.R) > 0.999999 && dot(U, this.U) > 0.999999 && dot(F, this.F) > 0.999999) return;
    this.R = { ...R }; this.U = { ...U }; this.F = { ...F };
    const { pos, u, v, w, idx } = this;
    let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
    for (let i = 0; i < u.length; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      u[i] = x * R.x + y * R.y + z * R.z;
      v[i] = x * U.x + y * U.y + z * U.z;
      w[i] = x * F.x + y * F.y + z * F.z;
      if (u[i] < umin) umin = u[i]; if (u[i] > umax) umax = u[i];
      if (v[i] < vmin) vmin = v[i]; if (v[i] > vmax) vmax = v[i];
    }
    this.cell = Math.max(umax - umin, vmax - vmin, 1e-6) / GRID_CELLS;
    this.u0 = umin; this.v0 = vmin;
    this.nu = Math.floor((umax - umin) / this.cell) + 1;
    this.nv = Math.floor((vmax - vmin) / this.cell) + 1;
    const nu = this.nu, cell = this.cell, rg = this.ranges;
    const counts = new Uint32Array(nu * this.nv + 1);
    const nt = idx.length / 3;
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const ua = u[a], ub = u[b], uc = u[c], va = v[a], vb = v[b], vc = v[c];
      const i0 = Math.floor(((ua < ub ? (ua < uc ? ua : uc) : (ub < uc ? ub : uc)) - umin) / cell);
      const i1 = Math.floor(((ua > ub ? (ua > uc ? ua : uc) : (ub > uc ? ub : uc)) - umin) / cell);
      const j0 = Math.floor(((va < vb ? (va < vc ? va : vc) : (vb < vc ? vb : vc)) - vmin) / cell);
      const j1 = Math.floor(((va > vb ? (va > vc ? va : vc) : (vb > vc ? vb : vc)) - vmin) / cell);
      rg[t * 4] = i0; rg[t * 4 + 1] = i1; rg[t * 4 + 2] = j0; rg[t * 4 + 3] = j1;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) counts[j * nu + i + 1]++;
    }
    for (let k = 1; k < counts.length; k++) counts[k] += counts[k - 1];
    this.cellStart = counts;
    const fill = counts.slice(0, -1);
    if (this.cellTris.length < counts[counts.length - 1]) this.cellTris = new Uint32Array(counts[counts.length - 1] * 1.25);
    const tris = this.cellTris;
    for (let t = 0; t < nt; t++) {
      const i0 = rg[t * 4], i1 = rg[t * 4 + 1], j0 = rg[t * 4 + 2], j1 = rg[t * 4 + 3];
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) tris[fill[j * nu + i]++] = t;
    }
  }

  /**
   * Profundidade (ao longo de F) da entrada e da saída do raio que passa por p,
   * ou null se o raio não acerta a malha (p está fora da silhueta).
   */
  span(p: P3): { entry: number; exit: number } | null {
    const pu = dot(p, this.R), pv = dot(p, this.U);
    const i = Math.floor((pu - this.u0) / this.cell), j = Math.floor((pv - this.v0) / this.cell);
    if (i < 0 || j < 0 || i >= this.nu || j >= this.nv) return null;
    const { u, v, w, idx } = this;
    let entry = Infinity, exit = -Infinity;
    const c = j * this.nu + i;
    for (let k = this.cellStart[c]; k < this.cellStart[c + 1]; k++) {
      const t = this.cellTris[k];
      const a = idx[t * 3], b = idx[t * 3 + 1], d = idx[t * 3 + 2];
      const det = (v[b] - v[d]) * (u[a] - u[d]) + (u[d] - u[b]) * (v[a] - v[d]);
      if (Math.abs(det) < 1e-18) continue;
      const l1 = ((v[b] - v[d]) * (pu - u[d]) + (u[d] - u[b]) * (pv - v[d])) / det;
      const l2 = ((v[d] - v[a]) * (pu - u[d]) + (u[a] - u[d]) * (pv - v[d])) / det;
      const l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      const hw = l1 * w[a] + l2 * w[b] + l3 * w[d];
      if (hw < entry) entry = hw;
      if (hw > exit) exit = hw;
    }
    return entry <= exit ? { entry, exit } : null;
  }

  /**
   * Quanto a mão precisa recuar (≥ 0, ao longo de −F) para nenhum ponto entrar na malha.
   * allowance[i]: penetração permitida do ponto i (negativa = folga mínima fora da pele,
   * p. ex. o raio do dedo naquele ponto; positiva = pode afundar até isso, a ponta que
   * palpa). Pontos fora da silhueta não restringem (a mão passa por cima ou ao lado do
   * gato). Pontos atrás do gato também são empurrados para a frente: como a mão segue a
   * mão real a cada quadro, um empurrão forte a levaria de um quadro para o outro para trás
   * do gato, e ela o atravessaria. Assim ela para na pele, por mais que se empurre.
   */
  pushBack(points: readonly P3[], allowance: readonly number[]): number {
    let back = 0;
    for (let i = 0; i < points.length; i++) {
      const s = this.span(points[i]);
      if (!s) continue;
      const pw = dot(points[i], this.F);
      back = Math.max(back, pw - s.entry - allowance[i]);
    }
    return back;
  }
}
