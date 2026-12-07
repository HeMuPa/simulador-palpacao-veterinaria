import { springForce, springMaxSlope } from './springForce';
import { k2From, type AbdomenMaterials, type TissueParams } from './params';
import { REGION, REGIONS, type Topology } from './gridTopology';
import { RestHash } from './spatialHash';
import { ptr, tryCreateSimdRuntime, type SimdRuntime } from './native/runtime';

/** Passo de tempo fixo da física (s). 40 subpassos por quadro a 60 fps. */
export const DT = 1 / 2400;

const DENSITY = 1050;         // kg/m³, tecido mole
const MASS_SAFETY = 1.0;      // m ≥ MASS_SAFETY · K · dt² garante estabilidade (ver derive())
const CONTACT_FACTOR = 40;    // rigidez de contato do dedo = CONTACT_FACTOR · K1 · h_pele
const VOLUME_FACTOR = 4;      // rigidez volumétrica dos tetraedros = VOLUME_FACTOR · K1
const SLEEP_SPEED = 2e-4;     // m/s: abaixo disso, sem sonda, o corpo "dorme"
const SLEEP_FRAMES = 3;
/** Distância ao repouso (m) abaixo da qual um nó tocado nesta palpação pode dormir. */
const REST_SLEEP_DIST = 1e-3;
const REST_SLEEP_DIST2 = REST_SLEEP_DIST * REST_SLEEP_DIST;
const REGION_PRIORITY = [3, 3, 3, 0, 1]; // órgão > pele > preenchimento
/** Raio da base do cilindro de ativação (m). ≤ 0 desliga o recorte. */
export const DEFAULT_ACTIVATION_RADIUS = 0.04;
/** Altura do cilindro de ativação, para dentro do tecido (m). ≤ 0 desliga o recorte. */
export const DEFAULT_ACTIVATION_HEIGHT = 0.05;

/** Dedo virtual: esfera que empurra os nós (força de penalidade). */
export interface Probe {
  active: boolean;
  center: [number, number, number];
  radius: number;
  /** Eixo unitário do cilindro de ativação: do centro para dentro do tecido. */
  axis: [number, number, number];
}

/**
 * Corpo deformável massa-mola (eq. 1 e 2 do artigo), com materiais por região e
 * nós pendurados (escravos) em faces 2:1.
 *
 * Integração: Euler semi-implícito com amortecimento implícito por nó. Para ficar
 * estável com qualquer rigidez escolhida nos controles, a massa de cada nó é
 * aumentada até m ≥ K·dt² ("mass scaling"). Isso torna a resposta quase estática,
 * o que combina com a palpação lenta (o artigo não achou dependência da velocidade).
 * As forças de equilíbrio não dependem da massa.
 *
 * O passo corre em WASM com SIMD f32x4 (quatro molas/tetraedros) quando o
 * ambiente oferece; senão usa os mesmos laços em TypeScript. Estado da física
 * em float32 para casar com os kernels.
 */
export class SoftBody {
  readonly topo: Topology;
  readonly n: number;
  readonly x: Float32Array;
  readonly v: Float32Array;
  readonly f: Float32Array;
  /** Posições de repouso. O enchimento da bexiga não as altera. */
  readonly xRest: Float32Array;
  readonly fixed: Uint8Array;
  readonly probe: Probe = { active: false, center: [0, 0, 0], radius: 0.006, axis: [0, 1, 0] };
  /** Força total que o tecido faz no dedo (N, vetor). */
  readonly reaction: [number, number, number] = [0, 0, 0];
  /**
   * Força resultante transmitida a cada região neste passo (N).
   * Só rins e bexiga: molas e tetraedros na interface com fill/pele.
   */
  readonly organForce: Float32Array;
  /** 1 se o passo corre nos kernels WASM SIMD. */
  readonly usesSimd: boolean;

  /** Cópia dos parâmetros da pele (contato); use regionParams para o resto. */
  params: TissueParams;
  readonly regionParams: TissueParams[];
  awake = true;
  /**
   * Cilindro de nós ativos: raio da base e altura (m) a partir do dedo,
   * ao longo de probe.axis (para dentro). Qualquer um ≤ 0 = volume inteiro.
   */
  activationRadius = DEFAULT_ACTIVATION_RADIUS;
  activationHeight = DEFAULT_ACTIVATION_HEIGHT;
  /** 1 = simula neste passo; 0 = congelado. */
  readonly active: Uint8Array;
  /** Quantos nós estão ativos (n se não houver recorte). */
  activeCount: number;
  /**
   * Caixa de atualização em coordenadas de repouso (m). Nós fora ficam na
   * pose de bind; intersecta o cilindro de ativação quando ele está ligado.
   */
  readonly clipMin = [-Infinity, -Infinity, -Infinity] as [number, number, number];
  readonly clipMax = [Infinity, Infinity, Infinity] as [number, number, number];
  clipEnabled = false;
  /** 1 = o nó de repouso está dentro da caixa. */
  readonly inBox: Uint8Array;

  private readonly restLen: Float32Array;
  /** Volume de repouso de cada tetraedro (todos orientados com volume > 0). */
  private readonly tetRest: Float32Array;
  private readonly tetKv: Float32Array;
  private readonly mass: Float32Array;
  private readonly damp: Float32Array;
  private readonly supportK: Float32Array;
  private readonly nodeVolume: Float64Array;
  /** Número de faces de contorno de cada nó (limita a rigidez de contato). */
  private readonly faceCount: Uint8Array;
  private readonly springK1: Float32Array;
  private readonly springK2: Float32Array;
  private readonly springEps: Float32Array;
  private readonly simd: SimdRuntime | null;
  /** A lista compacta da ilha ainda coincide com `active`. */
  private islandReady = false;
  private quietFrames = 0;
  private readonly restHash: RestHash;
  private allActive = true;
  private bladderActive = true;
  private readonly islandSprings: Uint32Array;
  private islandSpringCount = 0;
  private readonly islandTets: Uint32Array;
  private islandTetCount = 0;
  private lastProbeCx = NaN;
  private lastProbeCy = NaN;
  private lastProbeCz = NaN;
  private lastProbeR = NaN;
  private lastProbeH = NaN;
  private lastProbeAx = NaN;
  private lastProbeAy = NaN;
  private lastProbeAz = NaN;
  /** Há nós tocados que ainda não voltaram ao repouso (durante ou após o toque). */
  private pressLive = false;
  /** Esteve no cilindro nesta palpação (só dorme de volta no repouso). */
  private readonly touched: Uint8Array;
  /** No cilindro neste passo (posições de repouso). */
  private readonly inCyl: Uint8Array;
  private inCylValid = false;
  /** Acúmulo da força de interface por região (3 componentes × REGIONS). */
  private readonly organAcc: Float32Array;

  // Pressão interna e força da urina (bexiga)
  private readonly usePressure: boolean;
  private pressureStiffness = 0;
  private targetVolume = 0;
  /** Força total para fora (N) nas faces do corpo. Constante: não entra no mass scaling. */
  private urineForce = 0;
  /** Corte no Y de repouso (m). Faces com algum vértice acima ficam de fora. */
  private urethraY = Infinity;

  constructor(topo: Topology, materials: AbdomenMaterials, fixed: Uint8Array) {
    this.topo = topo;
    this.n = topo.nodeCount;
    const simd = tryCreateSimdRuntime(topo, fixed);
    this.simd = simd;
    this.usesSimd = simd !== null;
    if (simd) {
      this.x = simd.x;
      this.v = simd.v;
      this.f = simd.f;
      this.xRest = simd.xRest;
      this.fixed = simd.fixed;
      this.restLen = simd.restLen;
      this.tetRest = simd.tetRest;
      this.tetKv = simd.tetKv;
      this.mass = simd.mass;
      this.damp = simd.damp;
      this.supportK = simd.supportK;
      this.springK1 = simd.springK1;
      this.springK2 = simd.springK2;
      this.springEps = simd.springEps;
      this.active = simd.active;
      this.inBox = simd.inBox;
      this.islandSprings = simd.islandSprings;
      this.islandTets = simd.islandTets;
      this.organForce = simd.organForce;
      this.organAcc = simd.organAcc;
    } else {
      this.x = Float32Array.from(topo.rest);
      this.v = new Float32Array(this.n * 3);
      this.f = new Float32Array(this.n * 3);
      this.xRest = Float32Array.from(topo.rest);
      this.fixed = fixed;
      this.restLen = new Float32Array(topo.springA.length);
      this.tetRest = new Float32Array(topo.tets.length / 4);
      this.tetKv = new Float32Array(topo.tets.length / 4);
      this.mass = new Float32Array(this.n);
      this.damp = new Float32Array(this.n);
      this.supportK = new Float32Array(this.n);
      this.springK1 = new Float32Array(topo.springA.length);
      this.springK2 = new Float32Array(topo.springA.length);
      this.springEps = new Float32Array(topo.springA.length);
      this.active = new Uint8Array(this.n).fill(1);
      this.inBox = new Uint8Array(this.n).fill(1);
      this.islandSprings = new Uint32Array(topo.springA.length);
      this.islandTets = new Uint32Array(topo.tets.length / 4);
      this.organForce = new Float32Array(REGIONS.length);
      this.organAcc = new Float32Array(REGIONS.length * 3);
    }
    this.nodeVolume = new Float64Array(this.n);
    this.touched = new Uint8Array(this.n);
    this.inCyl = new Uint8Array(this.n);
    this.activeCount = this.n;
    this.restHash = new RestHash(topo.rest, Math.max(topo.maxH * 2, topo.h0 * 4));
    this.usePressure = topo.bladderFaces.length > 0;
    this.regionParams = [
      { ...materials.kidney },
      { ...materials.kidney },
      tissueOf(materials.bladder),
      { ...materials.fill },
      { ...materials.skin },
    ];
    this.params = { ...materials.skin };
    const tets = topo.tets, rest = topo.rest;
    for (let t = 0; t < tets.length; t += 4) {
      const vol = Math.abs(tetVolume(rest, tets[t], tets[t + 1], tets[t + 2], tets[t + 3]));
      const share = vol / 4;
      this.nodeVolume[tets[t]] += share;
      this.nodeVolume[tets[t + 1]] += share;
      this.nodeVolume[tets[t + 2]] += share;
      this.nodeVolume[tets[t + 3]] += share;
    }
    this.faceCount = new Uint8Array(this.n);
    for (const node of topo.boundaryFaces) this.faceCount[node]++;
    this.setRestScale(1);
  }

  setParams(params: TissueParams): void {
    this.setRegionParams('skin', params);
  }

  setRegionParams(region: (typeof REGIONS)[number] | number, params: TissueParams): void {
    const id = typeof region === 'number' ? region : REGIONS.indexOf(region);
    this.regionParams[id] = { ...params };
    if (id === REGION.kidney_right || id === REGION.kidney_left) {
      this.regionParams[REGION.kidney_right] = { ...params };
      this.regionParams[REGION.kidney_left] = { ...params };
    }
    if (id === REGION.skin) this.params = { ...params };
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

  /**
   * Recorta a simulação (e o mesh) à caixa AABB de repouso. Nós fora voltam
   * à pose de bind. min/max por eixo podem vir trocados; a caixa é ordenada.
   */
  setClipBox(min: readonly [number, number, number], max: readonly [number, number, number]): void {
    for (let c = 0; c < 3; c++) {
      this.clipMin[c] = Math.min(min[c], max[c]);
      this.clipMax[c] = Math.max(min[c], max[c]);
    }
    const rest = this.xRest, x = this.x, v = this.v;
    let inside = 0;
    for (let k = 0; k < this.n; k++) {
      const o = k * 3;
      const ok = rest[o] >= this.clipMin[0] && rest[o] <= this.clipMax[0]
        && rest[o + 1] >= this.clipMin[1] && rest[o + 1] <= this.clipMax[1]
        && rest[o + 2] >= this.clipMin[2] && rest[o + 2] <= this.clipMax[2];
      this.inBox[k] = ok ? 1 : 0;
      if (ok) { inside++; continue; }
      x[o] = rest[o]; x[o + 1] = rest[o + 1]; x[o + 2] = rest[o + 2];
      v[o] = v[o + 1] = v[o + 2] = 0;
      this.touched[k] = 0;
    }
    this.clipEnabled = inside < this.n;
    this.inCylValid = false;
    this.wake();
    if (this.activationRadius <= 0 || this.activationHeight <= 0) {
      this.activateAll();
      return;
    }
    if (this.pressLive) {
      this.applyRestGatedActive();
      return;
    }
    if (this.allActive) this.activateAll();
    else this.dropOutsideClip();
  }

  /** Remove da ilha os nós que saíram da caixa, sem acordar o volume. */
  private dropOutsideClip(): void {
    if (!this.clipEnabled) return;
    const { active, inBox } = this;
    for (let k = 0; k < this.n; k++) if (!inBox[k]) active[k] = 0;
    let n = 0;
    let bladder = false;
    const nodeRegion = this.topo.nodeRegion;
    for (let k = 0; k < this.n; k++) if (active[k]) {
      n++;
      if (nodeRegion[k] === REGION.bladder) bladder = true;
    }
    this.activeCount = n;
    this.allActive = n >= this.n;
    this.bladderActive = bladder || this.allActive;
    this.islandReady = false;
    this.rebuildIsland();
  }

  reset(): void {
    this.x.set(this.xRest);
    this.v.fill(0);
    this.reaction.fill(0);
    this.organForce.fill(0);
    this.organAcc.fill(0);
    this.pressLive = false;
    this.touched.fill(0);
    this.inCyl.fill(0);
    this.inCylValid = false;
    this.lastProbeCx = NaN;
    this.wake();
  }

  wake(): void {
    this.awake = true;
    this.quietFrames = 0;
  }

  /** Volume fechado pelas faces de contorno do abdômen (m³). */
  volume(pos: ArrayLike<number> = this.x): number {
    return surfaceVolume(pos, this.topo.boundaryFaces);
  }

  /** Volume atual dos tetraedros da bexiga (m³). */
  bladderVolume(pos: ArrayLike<number> = this.x): number {
    const simd = this.simd;
    if (simd && pos === this.x) {
      return simd.exports.bladder_volume(
        ptr(simd.x), ptr(simd.tets), ptr(simd.tetRegion), this.tetRest.length,
      );
    }
    const { tets, tetRegion } = this.topo;
    let vol = 0;
    for (let t = 0; t < tetRegion.length; t++) {
      if (tetRegion[t] !== REGION.bladder) continue;
      vol += tetVolume(pos, tets[t * 4], tets[t * 4 + 1], tets[t * 4 + 2], tets[t * 4 + 3]);
    }
    return vol;
  }

  /** Avança um quadro inteiro (vários subpassos). Retorna o número de subpassos executados. */
  advance(frameSeconds: number, maxSubsteps = 80): number {
    if (!this.awake && !this.probe.active) {
      this.organForce.fill(0);
      return 0;
    }
    const steps = Math.min(maxSubsteps, Math.max(1, Math.round(frameSeconds / DT)));
    for (let s = 0; s < steps; s++) this.step();
    this.updateSleep();
    return steps;
  }

  /** Um subpasso: forças (eq. 1 + apoio + pressão + dedo) e integração (eq. 2). */
  step(): void {
    this.updateActiveSet();
    if (this.simd) this.stepSimd();
    else this.stepJs();
  }

  private stepSimd(): void {
    const s = this.simd!;
    const k = s.exports;
    const { allActive } = this;
    k.zero_f32(ptr(this.f), this.f.length);
    k.zero_f32(ptr(this.organAcc), this.organAcc.length);

    const nSprings = allActive ? this.restLen.length : this.islandSpringCount;
    k.add_springs(
      ptr(s.x), ptr(s.f), ptr(s.springA), ptr(s.springB),
      ptr(s.restLen), ptr(s.springK1), ptr(s.springK2), ptr(s.springEps),
      ptr(s.nodeRegion), ptr(s.organAcc),
      ptr(s.islandSprings), nSprings, allActive ? 0 : 1,
    );
    const nTets = allActive ? this.tetRest.length : this.islandTetCount;
    k.add_tets(
      ptr(s.x), ptr(s.f), ptr(s.tets), ptr(s.tetRest), ptr(s.tetKv),
      ptr(s.tetRegion), ptr(s.nodeRegion), ptr(s.organAcc),
      ptr(s.islandTets), nTets, allActive ? 0 : 1,
    );
    k.commit_organ_force(ptr(s.organAcc), ptr(s.organForce));
    k.add_support(
      ptr(s.x), ptr(s.xRest), ptr(s.f), ptr(s.supportK),
      ptr(s.active), allActive ? 1 : 0, this.n,
    );

    if (this.bladderActive && this.usePressure && this.pressureStiffness > 0) {
      const vol = k.bladder_volume(ptr(s.x), ptr(s.tets), ptr(s.tetRegion), this.tetRest.length);
      const P = (this.pressureStiffness * (this.targetVolume - vol)) / this.targetVolume;
      k.add_body_faces(ptr(s.x), ptr(s.f), ptr(s.bladderFaces), ptr(s.xRest), this.urethraY, P, s.bladderFaces.length);
    }
    if (this.bladderActive && this.usePressure && this.urineForce !== 0) {
      const area = k.body_area(ptr(s.x), ptr(s.bladderFaces), ptr(s.xRest), this.urethraY, s.bladderFaces.length);
      if (area >= 1e-12) {
        k.add_body_faces(
          ptr(s.x), ptr(s.f), ptr(s.bladderFaces), ptr(s.xRest),
          this.urethraY, this.urineForce / area, s.bladderFaces.length,
        );
      }
    }

    if (this.probe.active) {
      const [cx, cy, cz] = this.probe.center;
      const radius = this.probe.radius;
      const kc = CONTACT_FACTOR * this.regionParams[REGION.skin].k1 * this.topo.contactH;
      const cull = (radius + 2 * this.topo.maxH) ** 2;
      k.add_probe(
        ptr(s.x), ptr(s.f), ptr(s.boundaryFaces), s.boundaryFaces.length,
        cx, cy, cz, radius, kc, cull, ptr(s.reaction),
      );
      this.reaction[0] = s.reaction[0];
      this.reaction[1] = s.reaction[1];
      this.reaction[2] = s.reaction[2];
    } else {
      this.reaction[0] = this.reaction[1] = this.reaction[2] = 0;
    }

    this.scatterHangingForces();
    k.integrate(
      ptr(s.x), ptr(s.v), ptr(s.f), ptr(s.xRest), ptr(s.mass), ptr(s.damp),
      ptr(s.fixed), ptr(s.inBox), ptr(s.active), ptr(s.isHanging),
      this.clipEnabled ? 1 : 0, allActive ? 1 : 0, DT, this.n,
    );
    this.followHanging();
  }

  private stepJs(): void {
    const { x, v, f, xRest, fixed, restLen, mass, damp, active, allActive } = this;
    const { isHanging } = this.topo;
    f.fill(0);
    this.organAcc.fill(0);

    if (allActive) {
      for (let s = 0; s < restLen.length; s++) this.addSpring(s);
    } else {
      const list = this.islandSprings;
      for (let i = 0; i < this.islandSpringCount; i++) this.addSpring(list[i]);
    }

    this.addTetVolume();
    this.commitOrganForce();

    for (let k = 0; k < this.n; k++) {
      if (!allActive && !active[k]) continue;
      const ks = this.supportK[k];
      if (ks <= 0) continue;
      const o = k * 3;
      f[o] -= ks * (x[o] - xRest[o]);
      f[o + 1] -= ks * (x[o + 1] - xRest[o + 1]);
      f[o + 2] -= ks * (x[o + 2] - xRest[o + 2]);
    }

    if (this.bladderActive && this.usePressure && this.pressureStiffness > 0) this.addPressure();
    if (this.bladderActive && this.usePressure && this.urineForce !== 0) this.addUrineForce();
    this.addProbe();
    this.scatterHangingForces();

    for (let k = 0; k < this.n; k++) {
      const o = k * 3;
      const pinned = fixed[k] || (this.clipEnabled && !this.inBox[k]);
      if (pinned || isHanging[k] || (!allActive && !active[k])) {
        v[o] = v[o + 1] = v[o + 2] = 0;
        if (pinned) {
          x[o] = xRest[o]; x[o + 1] = xRest[o + 1]; x[o + 2] = xRest[o + 2];
        }
        continue;
      }
      const invM = DT / mass[k];
      const denom = 1 + damp[k] * invM;
      for (let c = 0; c < 3; c++) {
        v[o + c] = (v[o + c] + f[o + c] * invM) / denom;
        x[o + c] += DT * v[o + c];
      }
    }
    this.followHanging();
  }

  private followHanging(): void {
    const { x, v, fixed, active, allActive } = this;
    for (const h of this.topo.hanging) {
      if (fixed[h.node] || (this.clipEnabled && !this.inBox[h.node])) continue;
      if (!allActive) {
        let live = active[h.node];
        if (!live) for (let m = 0; m < h.nMasters; m++) if (active[h.masters[m]]) { live = 1; break; }
        if (!live) continue;
      }
      let px = 0, py = 0, pz = 0, vx = 0, vy = 0, vz = 0;
      for (let m = 0; m < h.nMasters; m++) {
        const o = h.masters[m] * 3, w = h.weights[m];
        px += w * x[o]; py += w * x[o + 1]; pz += w * x[o + 2];
        vx += w * v[o]; vy += w * v[o + 1]; vz += w * v[o + 2];
      }
      const o = h.node * 3;
      x[o] = px; x[o + 1] = py; x[o + 2] = pz;
      v[o] = vx; v[o + 1] = vy; v[o + 2] = vz;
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

  private addSpring(s: number): void {
    const { x, f, restLen } = this;
    const { springA, springB, nodeRegion } = this.topo;
    const a = springA[s], b = springB[s];
    const i = a * 3, j = b * 3;
    const dx = x[i] - x[j], dy = x[i + 1] - x[j + 1], dz = x[i + 2] - x[j + 2];
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 1e-12) return;
    const F = springForce(len - restLen[s], restLen[s], this.springK1[s], this.springK2[s], this.springEps[s]) / len;
    const fx = F * dx, fy = F * dy, fz = F * dz;
    f[i] -= fx; f[i + 1] -= fy; f[i + 2] -= fz;
    f[j] += fx; f[j + 1] += fy; f[j + 2] += fz;
    const ra = nodeRegion[a], rb = nodeRegion[b];
    if (ra !== rb) {
      this.addOrganApplied(ra, -fx, -fy, -fz);
      this.addOrganApplied(rb, fx, fy, fz);
    }
  }

  /** Força de interface só conta em rim/bexiga (a pele e o fill são o caminho, não o alvo). */
  private addOrganApplied(region: number, fx: number, fy: number, fz: number): void {
    if (region > REGION.bladder) return;
    const o = region * 3;
    this.organAcc[o] += fx;
    this.organAcc[o + 1] += fy;
    this.organAcc[o + 2] += fz;
  }

  private commitOrganForce(): void {
    const acc = this.organAcc, out = this.organForce;
    out.fill(0);
    for (let r = 0; r <= REGION.bladder; r++) {
      const o = r * 3;
      out[r] = Math.hypot(acc[o], acc[o + 1], acc[o + 2]);
    }
  }

  private activateAll(): void {
    if (!this.clipEnabled) {
      this.active.fill(1);
      this.activeCount = this.n;
      this.allActive = true;
      this.bladderActive = true;
    } else {
      this.active.set(this.inBox);
      let n = 0;
      const nodeRegion = this.topo.nodeRegion;
      let bladder = false;
      for (let k = 0; k < this.n; k++) if (this.active[k]) {
        n++;
        if (nodeRegion[k] === REGION.bladder) bladder = true;
      }
      this.activeCount = n;
      this.allActive = n >= this.n;
      this.bladderActive = bladder || this.allActive;
    }
    this.lastProbeCx = NaN;
    this.islandReady = false;
    this.rebuildIsland();
  }

  /**
   * O cilindro marca nós desta palpação. Um nó marcado só volta a dormir se
   * retornar ao repouso — inclusive depois de soltar o dedo. Vizinhos que
   * nunca entraram no cilindro ficam congelados mesmo se uma mola puxar.
   */
  private updateActiveSet(): void {
    const R = this.activationRadius;
    const H = this.activationHeight;
    if (R <= 0 || H <= 0) {
      if (this.pressLive) this.endPressIsland();
      if (!this.allActive) this.activateAll();
      return;
    }
    if (!this.probe.active) {
      if (!this.pressLive) return;
      if (this.inCylValid) {
        this.inCyl.fill(0);
        this.inCylValid = false;
      }
      this.applyRestGatedActive();
      if (this.activeCount === 0) this.endPressIsland();
      return;
    }
    this.pressLive = true;
    this.wake();
    const [cx, cy, cz] = this.probe.center;
    let [ax, ay, az] = this.probe.axis;
    const alen = Math.hypot(ax, ay, az);
    if (alen < 1e-12) { ax = 0; ay = 1; az = 0; }
    else { ax /= alen; ay /= alen; az /= alen; }
    const poseChanged = !(
      cx === this.lastProbeCx && cy === this.lastProbeCy && cz === this.lastProbeCz
      && R === this.lastProbeR && H === this.lastProbeH
      && ax === this.lastProbeAx && ay === this.lastProbeAy && az === this.lastProbeAz
    );
    if (poseChanged || !this.inCylValid) {
      this.lastProbeCx = cx; this.lastProbeCy = cy; this.lastProbeCz = cz;
      this.lastProbeR = R; this.lastProbeH = H;
      this.lastProbeAx = ax; this.lastProbeAy = ay; this.lastProbeAz = az;
      this.inCyl.fill(0);
      this.restHash.queryCylinder(cx, cy, cz, ax, ay, az, R, H, this.topo.rest, this.inCyl);
      this.inCylValid = true;
      const touched = this.touched, inCyl = this.inCyl, inBox = this.inBox;
      const clip = this.clipEnabled;
      for (let k = 0; k < this.n; k++) if (inCyl[k] && (!clip || inBox[k])) touched[k] = 1;
    }
    this.applyRestGatedActive();
  }

  /** Todos os nós tocados voltaram ao repouso: pode congelar o volume. */
  private endPressIsland(): void {
    this.pressLive = false;
    this.touched.fill(0);
    this.inCyl.fill(0);
    this.inCylValid = false;
    this.active.fill(0);
    this.activeCount = 0;
    this.allActive = false;
    this.bladderActive = false;
    this.lastProbeCx = NaN;
    this.v.fill(0);
    this.awake = false;
    this.quietFrames = SLEEP_FRAMES;
    this.islandReady = false;
    this.rebuildIsland();
  }

  /**
   * Ativo = no cilindro agora, ou tocado nesta palpação e ainda fora do
   * repouso. Não acorda nó algum só porque uma mola aplicaria força.
   */
  private applyRestGatedActive(): void {
    const { x, xRest, inCyl, touched, active, inBox, clipEnabled } = this;
    let changed = 0;
    for (let k = 0; k < this.n; k++) {
      let v = 0;
      if (!(clipEnabled && !inBox[k])) {
        if (inCyl[k]) v = 1;
        else if (touched[k]) {
          const o = k * 3;
          const dx = x[o] - xRest[o], dy = x[o + 1] - xRest[o + 1], dz = x[o + 2] - xRest[o + 2];
          if (dx * dx + dy * dy + dz * dz > REST_SLEEP_DIST2) v = 1;
        }
      }
      changed |= active[k] ^ v;
      active[k] = v;
    }
    for (const h of this.topo.hanging) {
      if (clipEnabled && !inBox[h.node]) continue;
      if (active[h.node]) {
        for (let m = 0; m < h.nMasters; m++) {
          if (!clipEnabled || inBox[h.masters[m]]) {
            changed |= active[h.masters[m]] ^ 1;
            active[h.masters[m]] = 1;
          }
        }
      } else {
        for (let m = 0; m < h.nMasters; m++) if (active[h.masters[m]]) {
          changed |= active[h.node] ^ 1;
          active[h.node] = 1;
          break;
        }
      }
    }
    if (!changed && this.islandReady) return;
    let n = 0, bladder = false;
    const nodeRegion = this.topo.nodeRegion;
    for (let k = 0; k < this.n; k++) if (active[k]) {
      n++;
      if (nodeRegion[k] === REGION.bladder) bladder = true;
    }
    this.activeCount = n;
    this.allActive = n >= this.n;
    this.bladderActive = bladder || this.allActive;
    this.rebuildIsland();
  }

  private rebuildIsland(): void {
    if (this.allActive) {
      this.islandSpringCount = 0;
      this.islandTetCount = 0;
      this.islandReady = true;
      return;
    }
    const simd = this.simd;
    if (simd) {
      this.islandSpringCount = simd.exports.compact_springs(
        ptr(simd.springA), ptr(simd.springB), ptr(simd.active), ptr(simd.islandSprings), simd.springA.length,
      );
      this.islandTetCount = simd.exports.compact_tets(
        ptr(simd.tets), ptr(simd.active), ptr(simd.islandTets), this.tetRest.length,
      );
      this.islandReady = true;
      return;
    }
    const { springA, springB, tets } = this.topo;
    const active = this.active;
    let ns = 0;
    for (let s = 0; s < springA.length; s++) {
      if (active[springA[s]] | active[springB[s]]) this.islandSprings[ns++] = s;
    }
    this.islandSpringCount = ns;
    let nt = 0;
    const nTets = tets.length / 4;
    for (let t = 0; t < nTets; t++) {
      const o = t * 4;
      if (active[tets[o]] | active[tets[o + 1]] | active[tets[o + 2]] | active[tets[o + 3]])
        this.islandTets[nt++] = t;
    }
    this.islandTetCount = nt;
    this.islandReady = true;
  }

  private scatterHangingForces(): void {
    const { f } = this;
    const { hanging } = this.topo;
    for (const h of hanging) {
      const o = h.node * 3;
      const fx = f[o], fy = f[o + 1], fz = f[o + 2];
      f[o] = f[o + 1] = f[o + 2] = 0;
      for (let m = 0; m < h.nMasters; m++) {
        const mo = h.masters[m] * 3, w = h.weights[m];
        f[mo] += w * fx; f[mo + 1] += w * fy; f[mo + 2] += w * fz;
      }
    }
  }

  /**
   * Preservação de volume por tetraedro: E = ½·kv·(V − V0)²/V0. kv acompanha o K1
   * da região do tetraedro.
   */
  private addTetVolume(): void {
    const { x, f, tetRest, allActive } = this;
    const tets = this.topo.tets;
    const tetRegion = this.topo.tetRegion;
    const apply = (t: number) => {
      const kv = this.tetKv[t];
      const i0 = tets[t * 4] * 3, i1 = tets[t * 4 + 1] * 3, i2 = tets[t * 4 + 2] * 3, i3 = tets[t * 4 + 3] * 3;
      const ax = x[i1] - x[i0], ay = x[i1 + 1] - x[i0 + 1], az = x[i1 + 2] - x[i0 + 2];
      const bx = x[i2] - x[i0], by = x[i2 + 1] - x[i0 + 1], bz = x[i2 + 2] - x[i0 + 2];
      const cx = x[i3] - x[i0], cy = x[i3 + 1] - x[i0 + 1], cz = x[i3 + 2] - x[i0 + 2];
      const g1x = by * cz - bz * cy, g1y = bz * cx - bx * cz, g1z = bx * cy - by * cx;
      const g2x = cy * az - cz * ay, g2y = cz * ax - cx * az, g2z = cx * ay - cy * ax;
      const g3x = ay * bz - az * by, g3y = az * bx - ax * bz, g3z = ax * by - ay * bx;
      const vol = (ax * g1x + ay * g1y + az * g1z) / 6;
      const s = (-kv * (vol - tetRest[t])) / tetRest[t] / 6;
      const f1x = s * g1x, f1y = s * g1y, f1z = s * g1z;
      const f2x = s * g2x, f2y = s * g2y, f2z = s * g2z;
      const f3x = s * g3x, f3y = s * g3y, f3z = s * g3z;
      const f0x = -(f1x + f2x + f3x), f0y = -(f1y + f2y + f3y), f0z = -(f1z + f2z + f3z);
      f[i1] += f1x; f[i1 + 1] += f1y; f[i1 + 2] += f1z;
      f[i2] += f2x; f[i2 + 1] += f2y; f[i2 + 2] += f2z;
      f[i3] += f3x; f[i3 + 1] += f3y; f[i3 + 2] += f3z;
      f[i0] += f0x; f[i0 + 1] += f0y; f[i0 + 2] += f0z;
      // tet de fill/pele em nó de órgão: carga externa no órgão
      if (tetRegion[t] > REGION.bladder) {
        const ns = this.topo.nodeRegion;
        const n0 = tets[t * 4], n1 = tets[t * 4 + 1], n2 = tets[t * 4 + 2], n3 = tets[t * 4 + 3];
        this.addOrganApplied(ns[n0], f0x, f0y, f0z);
        this.addOrganApplied(ns[n1], f1x, f1y, f1z);
        this.addOrganApplied(ns[n2], f2x, f2y, f2z);
        this.addOrganApplied(ns[n3], f3x, f3y, f3z);
      }
    };
    if (allActive) {
      for (let t = 0; t < tetRest.length; t++) apply(t);
    } else {
      const list = this.islandTets;
      for (let i = 0; i < this.islandTetCount; i++) apply(list[i]);
    }
  }

  /** Face da bexiga com os três vértices em Y de repouso ≤ corte da uretra. */
  private isBodyFace(faceIndex: number): boolean {
    const faces = this.topo.bladderFaces;
    const cut = this.urethraY;
    const y0 = this.xRest[faces[faceIndex] * 3 + 1];
    const y1 = this.xRest[faces[faceIndex + 1] * 3 + 1];
    const y2 = this.xRest[faces[faceIndex + 2] * 3 + 1];
    return y0 <= cut && y1 <= cut && y2 <= cut;
  }

  private addPressure(): void {
    const P = (this.pressureStiffness * (this.targetVolume - this.bladderVolume())) / this.targetVolume;
    this.addBodyFaceForce(P);
  }

  /** Força total F para fora: P = F / área do corpo, mesmo repartido de addPressure. */
  private addUrineForce(): void {
    const area = this.bodyArea();
    if (area < 1e-12) return;
    this.addBodyFaceForce(this.urineForce / area);
  }

  private bodyArea(): number {
    const { x } = this;
    const faces = this.topo.bladderFaces;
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

  private addBodyFaceForce(P: number): void {
    const { x, f } = this;
    const faces = this.topo.bladderFaces;
    for (let t = 0; t < faces.length; t += 3) {
      if (!this.isBodyFace(t)) continue;
      const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
      const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
      const vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
      const s = P / 6;
      const fx = s * (uy * vz - uz * vy), fy = s * (uz * vx - ux * vz), fz = s * (ux * vy - uy * vx);
      for (const o of [a, b, c]) { f[o] += fx; f[o + 1] += fy; f[o + 2] += fz; }
    }
  }

  /**
   * Contato do dedo só nas faces externas do volume (pele). Penalidade k·(r − d)
   * repartida pelos pesos baricêntricos; a soma com sinal trocado é a força no dedo.
   */
  private addProbe(): void {
    const r = this.reaction;
    r[0] = r[1] = r[2] = 0;
    if (!this.probe.active) return;
    const { x, f } = this;
    const faces = this.topo.boundaryFaces;
    const [cx, cy, cz] = this.probe.center;
    const radius = this.probe.radius;
    const h = this.topo.contactH;
    const kc = CONTACT_FACTOR * this.regionParams[REGION.skin].k1 * h;
    const w = [0, 0, 0];
    const cull = (radius + 2 * this.topo.maxH) ** 2;
    for (let t = 0; t < faces.length; t += 3) {
      const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
      const ex = x[a] - cx, ey = x[a + 1] - cy, ez = x[a + 2] - cz;
      if (ex * ex + ey * ey + ez * ez > cull) continue;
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
      this.tetRest[t] = tetVolume(xr, tets[t * 4], tets[t * 4 + 1], tets[t * 4 + 2], tets[t * 4 + 3]);
    }
    this.targetVolume = this.bladderVolume(this.xRest);
    this.derive();
    this.reset();
  }

  /**
   * Massas e amortecimento a partir da rigidez atual, por região. Nós pendurados
   * espalham a rigidez para os mestres (não são graus de liberdade).
   */
  private derive(): void {
    this.refreshSpringMaterials();
    const tetRegion = this.topo.tetRegion;
    for (let t = 0; t < this.tetKv.length; t++) {
      this.tetKv[t] = VOLUME_FACTOR * this.regionParams[tetRegion[t]].k1;
    }
    const K = new Float64Array(this.n);
    const { springA, springB, hanging, isHanging } = this.topo;
    for (let s = 0; s < this.restLen.length; s++) {
      const slope = springMaxSlope(this.restLen[s], this.springK1[s], this.springK2[s], this.springEps[s]);
      K[springA[s]] += slope;
      K[springB[s]] += slope;
    }
    const tets = this.topo.tets, xr = this.xRest;
    for (let t = 0; t < this.tetRest.length; t++) {
      const kv = VOLUME_FACTOR * this.regionParams[tetRegion[t]].k1;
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
    if (this.usePressure && this.pressureStiffness > 0 && this.targetVolume > 0) {
      const area = new Float64Array(this.n);
      const faces = this.topo.bladderFaces;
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
      const gP = this.pressureStiffness / this.targetVolume;
      for (let k = 0; k < this.n; k++) K[k] += gP * area[k] * total;
    }
    for (const h of hanging) {
      const kh = K[h.node];
      if (kh === 0) continue;
      for (let m = 0; m < h.nMasters; m++) K[h.masters[m]] += h.weights[m] * kh;
      K[h.node] = 0;
    }
    const contact = CONTACT_FACTOR * this.regionParams[REGION.skin].k1 * this.topo.contactH;
    const nodeH = this.topo.nodeH, nodeRegion = this.topo.nodeRegion;
    for (let k = 0; k < this.n; k++) {
      if (isHanging[k]) { this.mass[k] = 1; this.damp[k] = 0; this.supportK[k] = 0; continue; }
      const support = this.regionParams[nodeRegion[k]].support * nodeH[k];
      const kk = K[k] + support + contact * this.faceCount[k];
      const p = this.regionParams[nodeRegion[k]];
      const m = Math.max(DENSITY * this.nodeVolume[k], MASS_SAFETY * kk * DT * DT);
      this.mass[k] = m;
      this.damp[k] = 2 * p.damping * Math.sqrt(kk * m);
      this.supportK[k] = support;
    }
  }

  private refreshSpringMaterials(): void {
    const { springA, springB, nodeRegion, nodeH } = this.topo;
    for (let s = 0; s < springA.length; s++) {
      const a = springA[s], b = springB[s];
      const ra = nodeRegion[a], rb = nodeRegion[b];
      const region = REGION_PRIORITY[ra] >= REGION_PRIORITY[rb] ? ra : rb;
      const p = this.regionParams[region];
      const h = Math.min(nodeH[a], nodeH[b]);
      this.springK1[s] = p.k1;
      this.springK2[s] = k2From(p, h);
      this.springEps[s] = p.epsC;
    }
  }

  private updateSleep(): void {
    if (this.probe.active || this.pressLive) { this.quietFrames = 0; return; }
    let maxV2 = 0;
    const { v, active, allActive } = this;
    for (let k = 0; k < this.n; k++) {
      if (!allActive && !active[k]) continue;
      const o = k * 3;
      const s = v[o] ** 2 + v[o + 1] ** 2 + v[o + 2] ** 2;
      if (s > maxV2) maxV2 = s;
    }
    if (maxV2 < SLEEP_SPEED * SLEEP_SPEED) {
      if (++this.quietFrames >= SLEEP_FRAMES) {
        this.awake = false;
        this.active.fill(0);
        this.activeCount = 0;
        this.allActive = false;
      }
    } else this.quietFrames = 0;
  }
}

function tissueOf(p: TissueParams): TissueParams {
  return { k1: p.k1, beta: p.beta, epsC: p.epsC, damping: p.damping, support: p.support };
}

function tetVolume(pos: ArrayLike<number>, n0: number, n1: number, n2: number, n3: number): number {
  const i0 = n0 * 3, i1 = n1 * 3, i2 = n2 * 3, i3 = n3 * 3;
  const ax = pos[i1] - pos[i0], ay = pos[i1 + 1] - pos[i0 + 1], az = pos[i1 + 2] - pos[i0 + 2];
  const bx = pos[i2] - pos[i0], by = pos[i2 + 1] - pos[i0 + 1], bz = pos[i2 + 2] - pos[i0 + 2];
  const cx = pos[i3] - pos[i0], cy = pos[i3 + 1] - pos[i0 + 1], cz = pos[i3 + 2] - pos[i0 + 2];
  return (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
}

function surfaceVolume(pos: ArrayLike<number>, faces: Uint32Array): number {
  let vol = 0;
  for (let t = 0; t < faces.length; t += 3) {
    const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
    vol += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1])
      - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c])
      + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  return vol / 6;
}

/**
 * Ponto do triângulo (a, b, c) mais próximo de p, em coordenadas baricêntricas
 * (Ericson, Real-Time Collision Detection, 5.1.5). a, b, c são offsets em x.
 */
function closestOnTriangle(
  x: Float32Array, a: number, b: number, c: number,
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
