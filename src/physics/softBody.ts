import { springForce, springMaxSlope } from './springForce';
import { k2From, type TissueParams } from './params';
import type { Topology } from './gridTopology';

/** Passo de tempo fixo da física (s). 40 subpassos por quadro a 60 fps. */
export const DT = 1 / 2400;

const DENSITY = 1050;         // kg/m³, tecido mole
const MASS_SAFETY = 1.0;      // m ≥ MASS_SAFETY · K · dt² garante estabilidade (ver derive())
const CONTACT_FACTOR = 40;    // rigidez de contato do dedo = CONTACT_FACTOR · K1 · h
const VOLUME_FACTOR = 4;      // rigidez volumétrica dos tetraedros = VOLUME_FACTOR · K1
const SLEEP_SPEED = 2e-4;     // m/s: abaixo disso, sem sonda, o corpo "dorme"
const SLEEP_FRAMES = 30;

/** Dedo virtual: esfera que empurra os nós (força de penalidade). */
export interface Probe {
  active: boolean;
  center: [number, number, number];
  radius: number;
}

/**
 * Corpo deformável massa-mola (eq. 1 e 2 do artigo).
 *
 * Integração: Euler semi-implícito com amortecimento implícito por nó. Para ficar
 * estável com qualquer rigidez escolhida nos controles, a massa de cada nó é
 * aumentada até m ≥ K·dt² ("mass scaling"). Isso torna a resposta quase estática,
 * o que combina com a palpação lenta (o artigo não achou dependência da velocidade).
 * As forças de equilíbrio não dependem da massa.
 */
export class SoftBody {
  readonly topo: Topology;
  readonly n: number;
  readonly x: Float64Array;
  readonly v: Float64Array;
  readonly f: Float64Array;
  /** Posições de repouso. O enchimento da bexiga não as altera. */
  readonly xRest: Float64Array;
  readonly fixed: Uint8Array;
  readonly probe: Probe = { active: false, center: [0, 0, 0], radius: 0.006 };
  /** Força total que o tecido faz no dedo (N, vetor). */
  readonly reaction: [number, number, number] = [0, 0, 0];

  params: TissueParams;
  awake = true;

  private readonly restLen: Float64Array;
  /** Volume de repouso de cada tetraedro (todos orientados com volume > 0). */
  private readonly tetRest: Float64Array;
  private readonly mass: Float64Array;
  private readonly damp: Float64Array;
  private readonly nodeVolume: Float64Array;
  /** Número de faces de contorno de cada nó (limita a rigidez de contato). */
  private readonly faceCount: Uint8Array;
  private k2 = 0;
  private quietFrames = 0;

  // Pressão interna e força da urina (bexiga)
  private readonly usePressure: boolean;
  private pressureStiffness = 0;
  private targetVolume = 0;
  private scale = 1;
  /** Força total para fora (N) nas faces do corpo. Constante: não entra no mass scaling. */
  private urineForce = 0;
  /** Corte no Y de repouso (m). Faces com algum vértice acima ficam de fora. */
  private urethraY = Infinity;

  constructor(topo: Topology, params: TissueParams, fixed: Uint8Array, usePressure = false) {
    this.topo = topo;
    this.n = topo.nodeCount;
    this.x = Float64Array.from(topo.rest);
    this.v = new Float64Array(this.n * 3);
    this.f = new Float64Array(this.n * 3);
    this.xRest = Float64Array.from(topo.rest);
    this.fixed = fixed;
    this.restLen = new Float64Array(topo.springA.length);
    this.tetRest = new Float64Array(topo.tets.length / 4);
    this.mass = new Float64Array(this.n);
    this.damp = new Float64Array(this.n);
    this.nodeVolume = new Float64Array(this.n);
    this.usePressure = usePressure;
    const tetVolume = topo.h ** 3 / 6;
    for (const node of topo.tets) this.nodeVolume[node] += tetVolume / 4;
    this.faceCount = new Uint8Array(this.n);
    for (const node of topo.boundaryFaces) this.faceCount[node]++;
    this.params = { ...params };
    this.setRestScale(1);
  }

  setParams(params: TissueParams): void {
    this.params = { ...params };
    this.derive();
    this.wake();
  }

  /**
   * Bexiga: rigidez volumétrica (Pa) em direção ao volume de repouso, força total
   * para fora (N) e corte Y de repouso (m). Não escala a geometria nem chama reset().
   */
  setUrine(pressureStiffness: number, force: number, urethraY: number): void {
    this.pressureStiffness = pressureStiffness;
    this.urineForce = force;
    this.urethraY = urethraY;
    this.derive();
    this.wake();
  }

  reset(): void {
    this.x.set(this.xRest);
    this.v.fill(0);
    this.reaction.fill(0);
    this.wake();
  }

  wake(): void {
    this.awake = true;
    this.quietFrames = 0;
  }

  /** Volume fechado pelas faces de contorno (m³). */
  volume(pos: Float64Array = this.x): number {
    const faces = this.topo.boundaryFaces;
    let vol = 0;
    for (let t = 0; t < faces.length; t += 3) {
      const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
      vol += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1])
        - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c])
        + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
    }
    return vol / 6;
  }

  /** Avança um quadro inteiro (vários subpassos). Retorna o número de subpassos executados. */
  advance(frameSeconds: number, maxSubsteps = 80): number {
    if (!this.awake && !this.probe.active) return 0;
    const steps = Math.min(maxSubsteps, Math.max(1, Math.round(frameSeconds / DT)));
    for (let s = 0; s < steps; s++) this.step();
    this.updateSleep();
    return steps;
  }

  /** Um subpasso: forças (eq. 1 + apoio + pressão + dedo) e integração (eq. 2). */
  step(): void {
    const { x, v, f, xRest, fixed, restLen, mass, damp, params: p } = this;
    const { springA, springB } = this.topo;
    const k1 = p.k1, k2 = this.k2, epsC = p.epsC;
    f.fill(0);

    // Molas: Σ F_ij · (r_i − r_j)/|r_i − r_j|
    for (let s = 0; s < restLen.length; s++) {
      const i = springA[s] * 3, j = springB[s] * 3;
      const dx = x[i] - x[j], dy = x[i + 1] - x[j + 1], dz = x[i + 2] - x[j + 2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-12) continue;
      const F = springForce(len - restLen[s], restLen[s], k1, k2, epsC) / len;
      f[i] -= F * dx; f[i + 1] -= F * dy; f[i + 2] -= F * dz;
      f[j] += F * dx; f[j + 1] += F * dy; f[j + 2] += F * dz;
    }

    this.addTetVolume();

    // Fixação: molas fracas até o repouso (ligamentos, mesentério, parede do corpo)
    const ks = p.support * this.topo.h;
    if (ks > 0) for (let i = 0; i < f.length; i++) f[i] -= ks * (x[i] - xRest[i]);

    if (this.usePressure && this.pressureStiffness > 0) this.addPressure();
    if (this.usePressure && this.urineForce !== 0) this.addUrineForce();
    this.addProbe();

    // Integração: v ← (v + dt·f/m) / (1 + dt·b/m);  x ← x + dt·v
    for (let k = 0; k < this.n; k++) {
      const o = k * 3;
      if (fixed[k]) {
        v[o] = v[o + 1] = v[o + 2] = 0;
        x[o] = xRest[o]; x[o + 1] = xRest[o + 1]; x[o + 2] = xRest[o + 2];
        continue;
      }
      const invM = DT / mass[k];
      const denom = 1 + damp[k] * invM;
      for (let c = 0; c < 3; c++) {
        v[o + c] = (v[o + c] + f[o + c] * invM) / denom;
        x[o + c] += DT * v[o + c];
      }
    }
  }

  /** Menor distância de um ponto (m) até a superfície de física atual. */
  surfaceDistance(px: number, py: number, pz: number): number {
    const { x } = this;
    const faces = this.topo.boundaryFaces;
    const w = [0, 0, 0];
    let best = Infinity;
    for (let t = 0; t < faces.length; t += 3) {
      const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
      closestOnTriangle(x, a, b, c, px, py, pz, w);
      const dx = w[0] * x[a] + w[1] * x[b] + w[2] * x[c] - px;
      const dy = w[0] * x[a + 1] + w[1] * x[b + 1] + w[2] * x[c + 1] - py;
      const dz = w[0] * x[a + 2] + w[1] * x[b + 2] + w[2] * x[c + 2] - pz;
      best = Math.min(best, dx * dx + dy * dy + dz * dz);
    }
    return Math.sqrt(best);
  }

  /** Deformação média |Δl/l0| das molas de cada nó (para o mapa de cores). */
  nodeStrain(out: Float32Array): void {
    const { x, restLen } = this;
    const { springA, springB } = this.topo;
    const count = new Uint16Array(this.n);
    out.fill(0);
    for (let s = 0; s < restLen.length; s++) {
      const a = springA[s], b = springB[s];
      const i = a * 3, j = b * 3;
      const len = Math.hypot(x[i] - x[j], x[i + 1] - x[j + 1], x[i + 2] - x[j + 2]);
      const strain = Math.abs(len - restLen[s]) / restLen[s];
      out[a] += strain; out[b] += strain;
      count[a]++; count[b]++;
    }
    for (let k = 0; k < this.n; k++) if (count[k]) out[k] /= count[k];
  }

  // ------------------------------------------------------------------ interno

  /**
   * Preservação de volume por tetraedro: E = ½·kv·(V − V0)²/V0. Não está no artigo,
   * mas é o complemento usual de malhas massa-mola de tecido: impede que nós
   * atravessem o tetraedro sob compressão (o que derruba a força) e deixa o
   * tecido quase incompressível. kv acompanha K1, então a calibração continua
   * sendo feita por um único controle de rigidez.
   */
  private addTetVolume(): void {
    const { x, f, tetRest } = this;
    const tets = this.topo.tets;
    const kv = VOLUME_FACTOR * this.params.k1;
    for (let t = 0; t < tetRest.length; t++) {
      const i0 = tets[t * 4] * 3, i1 = tets[t * 4 + 1] * 3, i2 = tets[t * 4 + 2] * 3, i3 = tets[t * 4 + 3] * 3;
      const ax = x[i1] - x[i0], ay = x[i1 + 1] - x[i0 + 1], az = x[i1 + 2] - x[i0 + 2];
      const bx = x[i2] - x[i0], by = x[i2 + 1] - x[i0 + 1], bz = x[i2 + 2] - x[i0 + 2];
      const cx = x[i3] - x[i0], cy = x[i3 + 1] - x[i0 + 1], cz = x[i3 + 2] - x[i0 + 2];
      // gradientes de 6V em relação a x1, x2, x3 (x0 = −soma)
      const g1x = by * cz - bz * cy, g1y = bz * cx - bx * cz, g1z = bx * cy - by * cx;
      const g2x = cy * az - cz * ay, g2y = cz * ax - cx * az, g2z = cx * ay - cy * ax;
      const g3x = ay * bz - az * by, g3y = az * bx - ax * bz, g3z = ax * by - ay * bx;
      const vol = (ax * g1x + ay * g1y + az * g1z) / 6;
      const s = (-kv * (vol - tetRest[t])) / tetRest[t] / 6;
      f[i1] += s * g1x; f[i1 + 1] += s * g1y; f[i1 + 2] += s * g1z;
      f[i2] += s * g2x; f[i2 + 1] += s * g2y; f[i2 + 2] += s * g2z;
      f[i3] += s * g3x; f[i3 + 1] += s * g3y; f[i3 + 2] += s * g3z;
      f[i0] -= s * (g1x + g2x + g3x); f[i0 + 1] -= s * (g1y + g2y + g3y); f[i0 + 2] -= s * (g1z + g2z + g3z);
    }
  }

  /** Face de contorno com os três vértices em Y de repouso ≤ corte da uretra. */
  private isBodyFace(faceIndex: number): boolean {
    const faces = this.topo.boundaryFaces;
    const cut = this.urethraY;
    const y0 = this.xRest[faces[faceIndex] * 3 + 1];
    const y1 = this.xRest[faces[faceIndex + 1] * 3 + 1];
    const y2 = this.xRest[faces[faceIndex + 2] * 3 + 1];
    return y0 <= cut && y1 <= cut && y2 <= cut;
  }

  private addPressure(): void {
    // P = kV · (V_alvo − V) / V_alvo, só nas faces do corpo (para fora)
    const P = (this.pressureStiffness * (this.targetVolume - this.volume())) / this.targetVolume;
    this.addBodyFaceForce(P);
  }

  /** Força total F para fora: P = F / área do corpo, mesmo repartido de addPressure. */
  private addUrineForce(): void {
    const area = this.bodyArea();
    if (area < 1e-12) return;
    this.addBodyFaceForce(this.urineForce / area);
  }

  /** Área atual (m²) das faces do corpo. A deformação não muda quem entra no corte. */
  private bodyArea(): number {
    const { x } = this;
    const faces = this.topo.boundaryFaces;
    let area = 0;
    for (let t = 0; t < faces.length; t += 3) {
      if (!this.isBodyFace(t)) continue;
      const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
      area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    }
    return area;
  }

  /** P · área · normal em cada face do corpo, repartido igualmente nos 3 vértices. */
  private addBodyFaceForce(P: number): void {
    const { x, f } = this;
    const faces = this.topo.boundaryFaces;
    for (let t = 0; t < faces.length; t += 3) {
      if (!this.isBodyFace(t)) continue;
      const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
      // força por vértice = P · (área · normal) / 3 = P · (u × v) / 6
      const s = P / 6;
      const fx = s * (uy * vz - uz * vy), fy = s * (uz * vx - ux * vz), fz = s * (ux * vy - uy * vx);
      for (const o of [a, b, c]) { f[o] += fx; f[o + 1] += fy; f[o + 2] += fz; }
    }
  }

  /**
   * Contato do dedo com a superfície: para cada face de contorno, o ponto mais
   * próximo do centro da esfera; se estiver dentro do raio, uma força de
   * penalidade k·(r − d) empurra a face para fora, repartida entre os 3 vértices
   * pelos pesos baricêntricos. A soma, com sinal trocado, é a força no dedo.
   */
  private addProbe(): void {
    const r = this.reaction;
    r[0] = r[1] = r[2] = 0;
    if (!this.probe.active) return;
    const { x, f } = this;
    const faces = this.topo.boundaryFaces;
    const [cx, cy, cz] = this.probe.center;
    const radius = this.probe.radius;
    const kc = CONTACT_FACTOR * this.params.k1 * this.topo.h;
    const w = [0, 0, 0];
    for (let t = 0; t < faces.length; t += 3) {
      const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
      // descarte rápido: vértice a longe demais
      const ex = x[a] - cx, ey = x[a + 1] - cy, ez = x[a + 2] - cz;
      if (ex * ex + ey * ey + ez * ez > (radius + 2 * this.topo.h) ** 2) continue;
      // só empurra se o dedo está do lado de fora da face (contato unilateral)
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nx * -ex + ny * -ey + nz * -ez <= 0) continue;
      closestOnTriangle(x, a, b, c, cx, cy, cz, w);
      const px = w[0] * x[a] + w[1] * x[b] + w[2] * x[c];
      const py = w[0] * x[a + 1] + w[1] * x[b + 1] + w[2] * x[c + 1];
      const pz = w[0] * x[a + 2] + w[1] * x[b + 2] + w[2] * x[c + 2];
      const dx = px - cx, dy = py - cy, dz = pz - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= radius * radius || d2 < 1e-16) continue;
      const d = Math.sqrt(d2);
      const push = (kc * (radius - d)) / d;
      const fx = push * dx, fy = push * dy, fz = push * dz;
      f[a] += w[0] * fx; f[a + 1] += w[0] * fy; f[a + 2] += w[0] * fz;
      f[b] += w[1] * fx; f[b + 1] += w[1] * fy; f[b + 2] += w[1] * fz;
      f[c] += w[2] * fx; f[c + 1] += w[2] * fy; f[c + 2] += w[2] * fz;
      r[0] -= fx; r[1] -= fy; r[2] -= fz;
    }
  }

  private setRestScale(scale: number): void {
    this.scale = scale;
    const rest = this.topo.rest;
    const centroid = [0, 0, 0];
    for (let k = 0; k < this.n; k++) for (let c = 0; c < 3; c++) centroid[c] += rest[k * 3 + c] / this.n;
    const s = Math.cbrt(scale);
    for (let i = 0; i < rest.length; i++) this.xRest[i] = centroid[i % 3] + (rest[i] - centroid[i % 3]) * s;
    const { springA, springB } = this.topo;
    for (let sp = 0; sp < this.restLen.length; sp++) {
      const i = springA[sp] * 3, j = springB[sp] * 3;
      this.restLen[sp] = Math.hypot(this.xRest[i] - this.xRest[j], this.xRest[i + 1] - this.xRest[j + 1], this.xRest[i + 2] - this.xRest[j + 2]);
    }
    const tets = this.topo.tets, xr = this.xRest;
    for (let t = 0; t < this.tetRest.length; t++) {
      const i0 = tets[t * 4] * 3, i1 = tets[t * 4 + 1] * 3, i2 = tets[t * 4 + 2] * 3, i3 = tets[t * 4 + 3] * 3;
      const ax = xr[i1] - xr[i0], ay = xr[i1 + 1] - xr[i0 + 1], az = xr[i1 + 2] - xr[i0 + 2];
      const bx = xr[i2] - xr[i0], by = xr[i2 + 1] - xr[i0 + 1], bz = xr[i2 + 2] - xr[i0 + 2];
      const cx = xr[i3] - xr[i0], cy = xr[i3 + 1] - xr[i0 + 1], cz = xr[i3 + 2] - xr[i0 + 2];
      this.tetRest[t] = (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    }
    this.targetVolume = this.volume(this.xRest);
    this.derive();
    this.reset();
  }

  /**
   * Massas e amortecimento a partir da rigidez atual. Para cada nó, K é um limite
   * superior da rigidez que ele sente (molas no trecho linear + apoio + contato +
   * pressão). Com m ≥ K·dt², o Euler semi-implícito não diverge.
   */
  private derive(): void {
    const p = this.params;
    const h = this.topo.h;
    this.k2 = k2From(p, h);
    const K = new Float64Array(this.n);
    const { springA, springB } = this.topo;
    for (let s = 0; s < this.restLen.length; s++) {
      const slope = springMaxSlope(this.restLen[s], p.k1, this.k2, p.epsC);
      K[springA[s]] += slope;
      K[springB[s]] += slope;
    }
    // limite de Gershgorin da preservação de volume, por tetraedro
    const kv = VOLUME_FACTOR * p.k1;
    const tets = this.topo.tets, xr = this.xRest;
    for (let t = 0; t < this.tetRest.length; t++) {
      const idx = [tets[t * 4], tets[t * 4 + 1], tets[t * 4 + 2], tets[t * 4 + 3]];
      const g = idx.map((_, k) => {
        const [a, b, c] = idx.filter((__, j) => j !== k).map((n) => n * 3);
        const ux = xr[b] - xr[a], uy = xr[b + 1] - xr[a + 1], uz = xr[b + 2] - xr[a + 2];
        const vx = xr[c] - xr[a], vy = xr[c + 1] - xr[a + 1], vz = xr[c + 2] - xr[a + 2];
        return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6;
      });
      const sum = g[0] + g[1] + g[2] + g[3];
      const scale = kv / Math.abs(this.tetRest[t]);
      for (let k = 0; k < 4; k++) K[idx[k]] += scale * g[k] * sum;
    }
    const support = p.support * h;
    const contact = CONTACT_FACTOR * p.k1 * h;
    if (this.usePressure && this.pressureStiffness > 0) {
      // limite de Gershgorin do termo de pressão, só nas faces do corpo (abaixo do corte)
      const area = new Float64Array(this.n);
      const faces = this.topo.boundaryFaces, xr = this.xRest;
      let total = 0;
      for (let t = 0; t < faces.length; t += 3) {
        if (!this.isBodyFace(t)) continue;
        const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
        const ux = xr[b] - xr[a], uy = xr[b + 1] - xr[a + 1], uz = xr[b + 2] - xr[a + 2];
        const vx = xr[c] - xr[a], vy = xr[c + 1] - xr[a + 1], vz = xr[c + 2] - xr[a + 2];
        const A = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 3;
        area[faces[t]] += A; area[faces[t + 1]] += A; area[faces[t + 2]] += A;
        total += 3 * A;
      }
      const g = this.pressureStiffness / this.targetVolume;
      for (let k = 0; k < this.n; k++) K[k] += g * area[k] * total;
    }
    for (let k = 0; k < this.n; k++) {
      const kk = K[k] + support + contact * this.faceCount[k];
      const m = Math.max(DENSITY * this.nodeVolume[k], MASS_SAFETY * kk * DT * DT);
      this.mass[k] = m;
      this.damp[k] = 2 * p.damping * Math.sqrt(kk * m);
    }
  }

  private updateSleep(): void {
    if (this.probe.active) { this.quietFrames = 0; return; }
    let maxV2 = 0;
    for (let i = 0; i < this.v.length; i += 3) {
      const s = this.v[i] ** 2 + this.v[i + 1] ** 2 + this.v[i + 2] ** 2;
      if (s > maxV2) maxV2 = s;
    }
    if (maxV2 < SLEEP_SPEED * SLEEP_SPEED) {
      if (++this.quietFrames >= SLEEP_FRAMES) this.awake = false;
    } else this.quietFrames = 0;
  }
}

/**
 * Ponto do triângulo (a, b, c) mais próximo de p, em coordenadas baricêntricas
 * (Ericson, Real-Time Collision Detection, 5.1.5). a, b, c são offsets em x.
 */
function closestOnTriangle(
  x: Float64Array, a: number, b: number, c: number,
  px: number, py: number, pz: number, out: number[],
): void {
  const abx = x[b] - x[a], aby = x[b + 1] - x[a + 1], abz = x[b + 2] - x[a + 2];
  const acx = x[c] - x[a], acy = x[c + 1] - x[a + 1], acz = x[c + 2] - x[a + 2];
  const apx = px - x[a], apy = py - x[a + 1], apz = pz - x[a + 2];
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out[0] = 1; out[1] = 0; out[2] = 0; return; }
  const bpx = px - x[b], bpy = py - x[b + 1], bpz = pz - x[b + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out[0] = 0; out[1] = 1; out[2] = 0; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); out[0] = 1 - v; out[1] = v; out[2] = 0; return; }
  const cpx = px - x[c], cpy = py - x[c + 1], cpz = pz - x[c + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out[0] = 0; out[1] = 0; out[2] = 1; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); out[0] = 1 - w; out[1] = 0; out[2] = w; return; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out[0] = 0; out[1] = 1 - w; out[2] = w; return;
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom, w = vc * denom;
  out[0] = 1 - v - w; out[1] = v; out[2] = w;
}
