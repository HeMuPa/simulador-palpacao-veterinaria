/**
 * Grade uniforme sobre as posições de repouso: consulta em cilindro O(bins + k),
 * sem reconstruir quando a malha deforma (a palpação é quase estática).
 */
export class RestHash {
  private readonly inv: number;
  private readonly bins = new Map<number, number[]>();

  constructor(rest: Float64Array, binSize: number) {
    this.inv = 1 / binSize;
    for (let k = 0; k < rest.length / 3; k++) {
      const key = this.keyAt(rest[k * 3], rest[k * 3 + 1], rest[k * 3 + 2]);
      let bin = this.bins.get(key);
      if (!bin) { bin = []; this.bins.set(key, bin); }
      bin.push(k);
    }
  }

  /**
   * Marca nós cujo repouso está no cilindro: base em (cx,cy,cz), eixo unitário
   * (ax,ay,az), raio r, altura h (ao longo do eixo, t ∈ [0, h]).
   */
  queryCylinder(
    cx: number, cy: number, cz: number,
    ax: number, ay: number, az: number,
    r: number, h: number,
    rest: Float64Array, out: Uint8Array,
  ): number {
    const inv = this.inv;
    const r2 = r * r;
    const ex = cx + ax * h, ey = cy + ay * h, ez = cz + az * h;
    const i0 = Math.floor((Math.min(cx, ex) - r) * inv), i1 = Math.floor((Math.max(cx, ex) + r) * inv);
    const j0 = Math.floor((Math.min(cy, ey) - r) * inv), j1 = Math.floor((Math.max(cy, ey) + r) * inv);
    const k0 = Math.floor((Math.min(cz, ez) - r) * inv), k1 = Math.floor((Math.max(cz, ez) + r) * inv);
    let n = 0;
    for (let iz = k0; iz <= k1; iz++) for (let iy = j0; iy <= j1; iy++) for (let ix = i0; ix <= i1; ix++) {
      const bin = this.bins.get(hash(ix, iy, iz));
      if (!bin) continue;
      for (const k of bin) {
        const o = k * 3;
        const dx = rest[o] - cx, dy = rest[o + 1] - cy, dz = rest[o + 2] - cz;
        const t = dx * ax + dy * ay + dz * az;
        if (t < 0 || t > h) continue;
        const px = dx - t * ax, py = dy - t * ay, pz = dz - t * az;
        if (px * px + py * py + pz * pz <= r2) { out[k] = 1; n++; }
      }
    }
    return n;
  }

  private keyAt(x: number, y: number, z: number): number {
    return hash(Math.floor(x * this.inv), Math.floor(y * this.inv), Math.floor(z * this.inv));
  }
}

function hash(ix: number, iy: number, iz: number): number {
  return ((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) | 0;
}
