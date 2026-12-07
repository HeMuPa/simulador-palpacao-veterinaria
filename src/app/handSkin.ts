import type { P3 } from './handPlace';

/** Malha da mão preparada por tools/prepare-hand.mjs (public/assets/hand.json). */
export interface HandRig {
  /** Mão da malha original. */
  hand: 'right' | 'left';
  /** Os 21 pontos do MediaPipe na malha em repouso (unidades do mesh). */
  rest: number[][];
  /** Ossos: [origem, ponta] em índices de landmark. Osso 0 = palma (punho → base do médio). */
  bones: [number, number][];
  positions: number[];
  indices: number[];
  /** 4 influências por vértice: índice do osso e peso. */
  joints: number[];
  weights: number[];
}

const INFLUENCES = 4;
/** Ossos do polegar (1–3): giram em relação à normal da palma, não ao eixo dos nós. */
const THUMB_BONES = new Set([1, 2, 3]);
/** Arestas rígidas da palma, para a escala da mão. */
const PALM_EDGES: [number, number][] = [[0, 5], [0, 17], [5, 17], [0, 9]];
/** Pontos presos à palma (rígidos com ela) e cadeias que saem deles. */
const PALM_POINTS = [0, 1, 5, 9, 13, 17];
const CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const FINGER_CHAINS = CHAINS.slice(1);
const DEG = Math.PI / 180;
/**
 * Dedos (como no Kalidokit, a referência para levar o MediaPipe a um modelo 3D): cada
 * junta vira só um ÂNGULO DE FLEXÃO, medido entre os segmentos reais consecutivos, no
 * plano do dedo (o desvio para o lado é descartado). O MediaPipe às vezes erra o sinal
 * da profundidade dos dedos (dedos apontando para a câmera); uma dobra para trás além do
 * limite fisiológico é tratada como erro de sinal e vira flexão. Limites em graus
 * (> 0 = para a palma); a base (MCP) também tem abertura lateral, em relação ao repouso.
 * A junta da ponta acompanha a do meio (DIP ≈ 2/3 da PIP, ± folga): a restrição
 * anatômica clássica, que também segura a ponta do indicador, que o MediaPipe costuma
 * dobrar demais. O polegar fica livre.
 */
const MCP_FLEX: [number, number] = [-20 * DEG, 95 * DEG];
const MCP_SPREAD = 25 * DEG;
const PIP_FLEX: [number, number] = [-5 * DEG, 110 * DEG];
const DIP_FLEX: [number, number] = [-10 * DEG, 90 * DEG];
const DIP_PER_PIP = 2 / 3;
const DIP_SLACK = 15 * DEG;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
/** Ângulo de junta: dobra para trás além do limite = erro de sinal (vira flexão); limita. */
const jointAngle = (a: number, [lo, hi]: [number, number]) => clamp(a < lo ? -a : a, lo, hi);

interface Frame { o: P3; x: P3; y: P3; z: P3; len: number }

const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: P3, b: P3): P3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const len = (a: P3) => Math.sqrt(dot(a, a));
const norm = (a: P3): P3 => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };

/**
 * Referencial de um osso a partir dos 21 pontos: y ao longo do osso; x = referência
 * ortogonalizada (eixo dos nós, do indicador ao mínimo, nos dedos e na palma; normal
 * da palma no polegar); z = x × y. O mesmo cálculo no repouso e no quadro atual dá uma
 * rotação própria, desde que a malha e a mão tenham a mesma lateralidade.
 */
function boneFrame(p: readonly P3[], bone: number, bones: [number, number][]): Frame {
  const [a, b] = bones[bone];
  const along = sub(p[b], p[a]);
  const y = norm(along);
  let ref = THUMB_BONES.has(bone)
    ? cross(sub(p[5], p[0]), sub(p[17], p[0]))
    : sub(p[17], p[5]);
  let x = sub(ref, { x: y.x * dot(ref, y), y: y.y * dot(ref, y), z: y.z * dot(ref, y) });
  if (len(x) < 1e-9) {
    ref = Math.abs(y.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
    x = sub(ref, { x: y.x * dot(ref, y), y: y.y * dot(ref, y), z: y.z * dot(ref, y) });
  }
  x = norm(x);
  return { o: p[a], x, y, z: cross(x, y), len: len(along) };
}

function palmScale(p: readonly P3[]): number {
  return PALM_EDGES.reduce((s, [a, b]) => s + len(sub(p[a], p[b])), 0);
}

/**
 * Pele da mão por linear blend skinning guiado pelos 21 pontos do MediaPipe. Cada osso
 * leva o vértice do repouso para o quadro atual: rotação do referencial do osso, escala
 * da mão (tamanho da palma) e, nos dedos, o comprimento atual de cada falange ao longo
 * do osso, para a ponta da malha cair na ponta do dedo. `mirror` espelha a malha (mão
 * direita ↔ esquerda): x → −x e a ordem dos triângulos invertida.
 */
export class HandSkin {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly hand: 'right' | 'left';
  private readonly rig: HandRig;
  private readonly rest: P3[];
  /** +1/−1: qual lado de z da palma é a palma (para onde os dedos fecham). */
  private readonly palmSide: number;
  /** Abertura lateral de repouso da base de cada dedo (rad), na ordem de FINGER_CHAINS. */
  private readonly restSpread: number[];
  private readonly restFrames: Frame[];
  private readonly restScale: number;
  /** Coordenadas de cada vértice no referencial de cada uma das suas influências. */
  private readonly local: Float32Array;
  /** Pesos renormalizados (o JSON os guarda arredondados; a soma precisa ser 1). */
  private readonly weights: Float32Array;

  constructor(rig: HandRig, mirror: boolean) {
    this.rig = rig;
    this.hand = mirror ? (rig.hand === 'right' ? 'left' : 'right') : rig.hand;
    const sx = mirror ? -1 : 1;
    const rest = rig.rest.map(([x, y, z]) => ({ x: x * sx, y, z }));
    this.rest = rest;
    const n = rig.positions.length / 3;
    const restPos = Float32Array.from(rig.positions, (v, i) => (i % 3 === 0 ? v * sx : v));
    this.positions = Float32Array.from(restPos);
    this.indices = Uint32Array.from(rig.indices);
    if (mirror)
      for (let t = 0; t < this.indices.length; t += 3)
        [this.indices[t + 1], this.indices[t + 2]] = [this.indices[t + 2], this.indices[t + 1]];
    this.restFrames = rig.bones.map((_, k) => boneFrame(rest, k, rig.bones));
    this.restScale = palmScale(rest);
    const palm = this.restFrames[0];
    // na malha os dedos estão levemente fechados: isso diz de que lado fica a palma
    const curl = FINGER_CHAINS.reduce((acc, c) => acc + dot(sub(rest[c[3]], rest[c[0]]), palm.z), 0);
    this.palmSide = curl >= 0 ? 1 : -1;
    this.restSpread = FINGER_CHAINS.map((c) => Math.asin(clamp(dot(norm(sub(rest[c[1]], rest[c[0]])), palm.x), -1, 1)));
    this.local = new Float32Array(n * INFLUENCES * 3);
    this.weights = new Float32Array(n * INFLUENCES);
    for (let v = 0; v < n; v++) {
      let sum = 0;
      for (let k = 0; k < INFLUENCES; k++) sum += Math.max(0, rig.weights[v * INFLUENCES + k]);
      for (let k = 0; k < INFLUENCES; k++)
        this.weights[v * INFLUENCES + k] = sum > 0 ? Math.max(0, rig.weights[v * INFLUENCES + k]) / sum : k === 0 ? 1 : 0;
    }
    for (let v = 0; v < n; v++) {
      const p = { x: restPos[v * 3], y: restPos[v * 3 + 1], z: restPos[v * 3 + 2] };
      for (let k = 0; k < INFLUENCES; k++) {
        const f = this.restFrames[rig.joints[v * INFLUENCES + k]];
        const d = sub(p, f.o), o = (v * INFLUENCES + k) * 3;
        this.local[o] = dot(d, f.x); this.local[o + 1] = dot(d, f.y); this.local[o + 2] = dot(d, f.z);
      }
    }
  }

  /**
   * Esqueleto com as PROPORÇÕES da malha e os ÂNGULOS da mão real, dentro de limites
   * anatômicos (cinemática direta):
   * a palma é a da malha, girada pelo referencial da palma real e escalada pelo tamanho
   * dela; cada osso dos dedos sai da junta anterior na direção do osso real, com o
   * comprimento da malha. Sem isso os dedos seriam esticados para as proporções do
   * MediaPipe (dedos ~25 % mais curtos que os da malha em relação à palma) e ficariam
   * grossos e deformados nas juntas. Mesmo referencial e escala de `points`.
   */
  retarget(points: readonly P3[], out: P3[]): void {
    const { rest } = this;
    const s = palmScale(points) / this.restScale;
    const cur = boneFrame(points, 0, this.rig.bones), r = this.restFrames[0];
    for (let i = 0; i < 21; i++) out[i] ??= { x: 0, y: 0, z: 0 };
    for (const i of PALM_POINTS) {
      const d = sub(rest[i], rest[0]);
      const lx = dot(d, r.x) * s, ly = dot(d, r.y) * s, lz = dot(d, r.z) * s;
      const o = points[0];
      out[i].x = o.x + cur.x.x * lx + cur.y.x * ly + cur.z.x * lz;
      out[i].y = o.y + cur.x.y * lx + cur.y.y * ly + cur.z.y * lz;
      out[i].z = o.z + cur.x.z * lx + cur.y.z * ly + cur.z.z * lz;
    }
    const place = (c: number[], k: number, dir: P3) => {
      const l = len(sub(rest[c[k]], rest[c[k - 1]])) * s, prev = out[c[k - 1]];
      out[c[k]].x = prev.x + dir.x * l; out[c[k]].y = prev.y + dir.y * l; out[c[k]].z = prev.z + dir.z * l;
    };
    // polegar: livre (direções da mão real)
    const thumb = CHAINS[0];
    for (let k = 1; k < thumb.length; k++) place(thumb, k, norm(sub(points[thumb[k]], points[thumb[k - 1]])));
    // dedos: com limites anatômicos
    const palmward = { x: cur.z.x * this.palmSide, y: cur.z.y * this.palmSide, z: cur.z.z * this.palmSide };
    // eixo de flexão de um segmento: o eixo dos nós, perpendicular ao segmento; e o lado da palma
    const bendFrame = (along: P3) => {
      const k = dot(cur.x, along);
      const ax = norm({ x: cur.x.x - along.x * k, y: cur.x.y - along.y * k, z: cur.x.z - along.z * k });
      const cq = cross(ax, along);
      return { ax, q: { x: cq.x * this.palmSide, y: cq.y * this.palmSide, z: cq.z * this.palmSide } };
    };
    FINGER_CHAINS.forEach((c, f) => {
      // base: abertura lateral (em torno do eixo dos nós) e flexão (para a palma)
      const d = norm(sub(points[c[1]], points[c[0]]));
      const spread = clamp(Math.asin(clamp(dot(d, cur.x), -1, 1)), this.restSpread[f] - MCP_SPREAD, this.restSpread[f] + MCP_SPREAD);
      const flex = jointAngle(Math.atan2(dot(d, palmward), dot(d, cur.y)), MCP_FLEX);
      const cs = Math.cos(spread), sn = Math.sin(spread), cf = Math.cos(flex), sf = Math.sin(flex);
      let parent = norm({
        x: cs * (cf * cur.y.x + sf * palmward.x) + sn * cur.x.x,
        y: cs * (cf * cur.y.y + sf * palmward.y) + sn * cur.x.y,
        z: cs * (cf * cur.y.z + sf * palmward.z) + sn * cur.x.z,
      });
      place(c, 1, parent);
      // juntas do meio e da ponta: ângulo medido nos segmentos REAIS, aplicado no esqueleto da malha
      let realParent = d, pip = 0;
      for (let k = 2; k < 4; k++) {
        const dk = norm(sub(points[c[k]], points[c[k - 1]]));
        const real = bendFrame(realParent);
        let phi = jointAngle(Math.atan2(dot(dk, real.q), dot(dk, realParent)), k === 2 ? PIP_FLEX : DIP_FLEX);
        if (k === 2) pip = phi;
        else phi = clamp(phi, DIP_PER_PIP * pip - DIP_SLACK, DIP_PER_PIP * pip + DIP_SLACK);
        const { q } = bendFrame(parent);
        parent = norm({
          x: Math.cos(phi) * parent.x + Math.sin(phi) * q.x,
          y: Math.cos(phi) * parent.y + Math.sin(phi) * q.y,
          z: Math.cos(phi) * parent.z + Math.sin(phi) * q.z,
        });
        place(c, k, parent);
        realParent = dk;
      }
    });
  }

  /**
   * Deforma a pele para 21 pontos (mesmo referencial em que serão desenhados). Use os
   * pontos de `retarget` para a malha manter as próprias proporções.
   */
  update(points: readonly P3[]): void {
    const { rig, local, positions, weights } = this;
    const s = palmScale(points) / this.restScale;
    const frames = rig.bones.map((_, k) => boneFrame(points, k, rig.bones));
    // escala ao longo de cada osso: palma pela mão inteira, falanges pelo próprio comprimento
    const along = frames.map((f, k) => (k === 0 || this.restFrames[k].len < 1e-9 ? s : f.len / this.restFrames[k].len));
    const n = positions.length / 3;
    for (let v = 0; v < n; v++) {
      let px = 0, py = 0, pz = 0;
      for (let k = 0; k < INFLUENCES; k++) {
        const w = weights[v * INFLUENCES + k];
        if (w <= 0) continue;
        const bone = rig.joints[v * INFLUENCES + k], f = frames[bone];
        const o = (v * INFLUENCES + k) * 3;
        const lx = local[o] * s, ly = local[o + 1] * along[bone], lz = local[o + 2] * s;
        px += w * (f.o.x + f.x.x * lx + f.y.x * ly + f.z.x * lz);
        py += w * (f.o.y + f.x.y * lx + f.y.y * ly + f.z.y * lz);
        pz += w * (f.o.z + f.x.z * lx + f.y.z * ly + f.z.z * lz);
      }
      positions[v * 3] = px; positions[v * 3 + 1] = py; positions[v * 3 + 2] = pz;
    }
  }
}

export { chiralityScore } from './handPlace';
