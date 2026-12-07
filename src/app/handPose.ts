/**
 * Mão 3D a partir de uma webcam e do MediaPipe Hands, e sua projeção no mundo da clínica.
 * Tudo puro (sem DOM nem Babylon), para testar isolado.
 *
 * 1. Pose: o MediaPipe dá a mão em metros já girada (`worldLandmarks`, centrada na própria
 *    mão) e os mesmos pontos na imagem. Falta só a translação T até a câmera: com a câmera
 *    pinhole (u = X/Z), cada ponto dá duas equações lineares em T, resolvidas por mínimos
 *    quadrados (3×3). Girar a mão não muda T, ao contrário do tamanho aparente da palma.
 * 2. Referencial: a webcam olha para o usuário. No referencial dela (x à direita na imagem,
 *    y para baixo, z da câmera para o usuário), a direita do usuário é −x, cima é −y e
 *    "para a frente" (em direção à tela) é −z. Em coordenadas do usuário a mão entra na
 *    cena pelos eixos da câmera virtual: aproximar a mão da webcam empurra a mão virtual
 *    para dentro da cena, e ela parece menor pela perspectiva, não maior.
 */

export interface P2 { x: number; y: number }
export interface P3 { x: number; y: number; z: number }

/** Ponta do indicador (MediaPipe Hands). */
export const TIP = 8;

/** Distância focal em pixels a partir do campo de visão horizontal (graus). */
export function focalPx(width: number, hfovDeg: number): number {
  return width / 2 / Math.tan((hfovDeg * Math.PI) / 360);
}

/**
 * Translação câmera ← mão (m) por mínimos quadrados lineares.
 * image: landmarks normalizados (0–1); world: worldLandmarks (m), mesmos índices.
 * Retorna null se o sistema for degenerado ou a mão ficar atrás da câmera.
 */
export function solveHandTranslation(
  image: readonly P2[], world: readonly P3[], width: number, height: number, f: number,
): P3 | null {
  const n = Math.min(image.length, world.length);
  if (n < 3 || !(width > 0 && height > 0 && f > 0)) return null;
  const cx = width / 2, cy = height / 2;
  // Tx − u·Tz = u·Pz − Px  e  Ty − v·Tz = v·Pz − Py: normais AᵀA e Aᵀb acumuladas direto
  let a00 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0, b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const u = (image[i].x * width - cx) / f, v = (image[i].y * height - cy) / f;
    const P = world[i];
    const ru = u * P.z - P.x, rv = v * P.z - P.y;
    a00 += 1; a02 += -u; a22 += u * u; b0 += ru; b2 += -u * ru;
    a11 += 1; a12 += -v; a22 += v * v; b1 += rv; b2 += -v * rv;
  }
  const s = a22 - (a02 * a02) / a00 - (a12 * a12) / a11;
  if (!(Math.abs(s) > 1e-12)) return null;
  const tz = (b2 - (a02 * b0) / a00 - (a12 * b1) / a11) / s;
  if (!(tz > 0) || !Number.isFinite(tz)) return null;
  return { x: (b0 - a02 * tz) / a00, y: (b1 - a12 * tz) / a11, z: tz };
}

/** Erro médio de reprojeção (px) da mão `world` transladada por T. */
export function reprojectionError(
  image: readonly P2[], world: readonly P3[], T: P3, width: number, height: number, f: number,
): number {
  const n = Math.min(image.length, world.length);
  let e = 0;
  for (let i = 0; i < n; i++) {
    const z = world[i].z + T.z;
    const px = ((world[i].x + T.x) / z) * f + width / 2, py = ((world[i].y + T.y) / z) * f + height / 2;
    e += Math.hypot(px - image[i].x * width, py - image[i].y * height);
  }
  return n ? e / n : Infinity;
}

export interface HandPose {
  /** Translação câmera ← mão (m). */
  T: P3;
  /** worldLandmarks (m, centrados na mão), já com o sinal de z conferido. */
  shape: P3[];
}

const sub3 = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot3 = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross3 = (a: P3, b: P3): P3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/**
 * Lateralidade pelos pontos 3D (referencial destro): os dedos curvam para o lado da
 * palma, e numa mão direita (indicador − punho) × (mínimo − punho) aponta para a palma.
 * > 0 sugere direita, < 0 esquerda; perto de 0 (mão espalmada) não decide. Inverter o z
 * dos pontos inverte o sinal: é assim que se detecta profundidade invertida quando a
 * lateralidade é conhecida.
 */
export function chiralityScore(p: readonly P3[]): number {
  const c = cross3(sub3(p[5], p[0]), sub3(p[17], p[0]));
  const l = Math.sqrt(dot3(c, c)) || 1;
  const n = { x: c.x / l, y: c.y / l, z: c.z / l };
  let s = 0;
  for (const [mcp, tip] of [[5, 8], [9, 12], [13, 16], [17, 20]]) s += dot3(sub3(p[tip], p[mcp]), n);
  return s / Math.max(Math.sqrt(dot3(sub3(p[9], p[0]), sub3(p[9], p[0]))), 1e-9);
}

/** |chiralityScore| a partir do qual a curvatura dos dedos decide o sinal de z. */
const Z_DECIDE = 0.4;

/**
 * Pose por quadro. O MediaPipe às vezes devolve a profundidade dos worldLandmarks
 * invertida (mão vista de perfil ou deitada, dedos apontando para a câmera: o modelo
 * não sabe se a mão se afasta ou se aproxima). Com a lateralidade conhecida (`side`, do
 * rótulo do MediaPipe), a curvatura dos dedos diz se o z veio invertido; com a mão
 * espalmada (curvatura perto de zero) mantém a última decisão. Sem `side` a forma é
 * usada como veio (a mão reconstruída por HandLift já tem o sentido de cada osso).
 */
export class HandPoseSolver {
  private flip = false;

  get zFlipped(): boolean {
    return this.flip;
  }

  solve(
    image: readonly P2[], world: readonly P3[], width: number, height: number, f: number,
    side?: 'right' | 'left',
  ): HandPose | null {
    if (side) {
      const score = chiralityScore(world);
      if (Math.abs(score) > Z_DECIDE) this.flip = (score > 0) !== (side === 'right');
    }
    const flip = side !== undefined && this.flip; // sem lado: usa a forma como veio
    const shape = world.map((p) => ({ x: p.x, y: p.y, z: flip ? -p.z : p.z }));
    const T = solveHandTranslation(image, shape, width, height, f);
    return T ? { T, shape } : null;
  }
}

/** Ossos da mão em árvore a partir do punho (pai antes do filho). */
export const HAND_TREE: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
];
/** Ossos rígidos da palma (índices em HAND_TREE), mais a largura 5–17, para a escala. */
const PALM_TREE = [4, 8, 12, 16];
/** Palma de frente para a câmera: |componente z da normal| acima disto. */
const FRONTAL = 0.85;
/** Quadros de frente para a câmera antes de passar a reconstruir pelos pontos 2D. */
const LIFT_MIN_SAMPLES = 8;
const LIFT_EMA = 1 / 30;

/**
 * Mão 3D a partir dos pontos 2D e dos comprimentos dos ossos (Taylor, "Reconstruction of
 * articulated objects from point correspondences in a single uncalibrated image", CVIU
 * 2000). Os pontos 2D do MediaPipe são precisos; o 3D (worldLandmarks) não: com a palma
 * de frente para a câmera ele inclina os dedos ~40° na profundidade, e com a mão deitada
 * (dedos apontando para a câmera) encolhe e desmonta a palma. Aqui:
 *  - os comprimentos dos ossos (m) são aprendidos dos worldLandmarks só nos quadros com a
 *    palma de frente para a câmera, quando eles são confiáveis;
 *  - a cada quadro, a escala (px por m) vem do osso da palma menos encurtado na imagem, e
 *    cada osso ganha a profundidade que falta para ter o comprimento aprendido:
 *    |Δz| = √(L² − Δx² − Δy²). O MediaPipe só decide o SENTIDO (para a câmera ou para
 *    longe dela), pela profundidade relativa dos landmarks.
 * Mão espalmada: ossos inteiros na imagem → dedos retos. Mão deitada: o encurtamento
 * mostra que os dedos apontam para a câmera. Projeção ortográfica escalada (a mão é
 * pequena perto da distância à câmera); referencial da câmera, como os worldLandmarks.
 */
export class HandLift {
  private readonly len = new Float64Array(HAND_TREE.length);
  private width = 0;
  private samples = 0;

  get ready(): boolean {
    return this.samples >= LIFT_MIN_SAMPLES;
  }

  /** Comprimentos aprendidos (m), na ordem de HAND_TREE. */
  get lengths(): readonly number[] {
    return Array.from(this.len);
  }

  /** Aprende os comprimentos com os worldLandmarks se a palma estiver de frente para a câmera. */
  learn(world: readonly P3[]): boolean {
    const n = cross3(sub3(world[5], world[0]), sub3(world[17], world[0]));
    const ln = Math.sqrt(dot3(n, n));
    if (!(ln > 0) || Math.abs(n.z) / ln < FRONTAL) return false;
    const a = this.samples < 1 / LIFT_EMA ? 1 / (this.samples + 1) : LIFT_EMA;
    HAND_TREE.forEach(([i, j], k) => {
      const d = sub3(world[j], world[i]);
      this.len[k] += a * (Math.sqrt(dot3(d, d)) - this.len[k]);
    });
    const w = sub3(world[17], world[5]);
    this.width += a * (Math.sqrt(dot3(w, w)) - this.width);
    this.samples++;
    return true;
  }

  /**
   * Reconstrói a mão (m, origem no punho, eixos da câmera: x à direita, y para baixo, z
   * para longe) a partir dos landmarks normalizados. `image[i].z` (profundidade relativa
   * do MediaPipe) só dá o sentido de cada osso. Falso se ainda não aprendeu ou sem escala.
   */
  lift(image: readonly P3[], width: number, height: number, out: P3[]): boolean {
    if (!this.ready) return false;
    const px = (i: number) => ({ x: image[i].x * width, y: image[i].y * height });
    let s = 0;
    for (const k of PALM_TREE) {
      const [i, j] = HAND_TREE[k], a = px(i), b = px(j);
      if (this.len[k] > 0) s = Math.max(s, Math.hypot(b.x - a.x, b.y - a.y) / this.len[k]);
    }
    if (this.width > 0) {
      const a = px(5), b = px(17);
      s = Math.max(s, Math.hypot(b.x - a.x, b.y - a.y) / this.width);
    }
    if (!(s > 0)) return false;
    out[0] = { x: 0, y: 0, z: 0 };
    HAND_TREE.forEach(([i, j], k) => {
      const a = px(i), b = px(j);
      const dx = (b.x - a.x) / s, dy = (b.y - a.y) / s;
      const rest = this.len[k] * this.len[k] - dx * dx - dy * dy;
      const dz = rest > 0 ? Math.sign(image[j].z - image[i].z) * Math.sqrt(rest) : 0;
      const o = out[i];
      out[j] = { x: o.x + dx, y: o.y + dy, z: o.z + dz };
    });
    return true;
  }
}

/** Ponto no referencial da webcam → referencial do usuário (direita, cima, frente). */
export function camToUser(p: P3): P3 {
  return { x: -p.x, y: -p.y, z: -p.z };
}

export interface ProjectionParams {
  /** Ganho do deslocamento da mão: para os lados/cima (x, y) e para a frente (z). */
  lateralGain: number;
  depthGain: number;
  /** Escala da mão desenhada (1 = tamanho real). */
  handScale: number;
}

/**
 * Pontos da mão no referencial do usuário (m), relativos ao ponto "casa" da cena:
 * a ponta do indicador anda com o deslocamento da ponta real desde o Recentrar
 * (`originTip`, no referencial da webcam), com ganho; o resto da mão é a forma 3D
 * real em volta dela, na escala `handScale`. Quem chama converte (direita, cima, frente)
 * nos eixos da câmera virtual e soma o ponto "casa".
 */
export function projectHand(pose: HandPose, originTip: P3, p: ProjectionParams, out: P3[]): void {
  const s = pose.shape, tip = s[TIP];
  const d = camToUser({
    x: tip.x + pose.T.x - originTip.x,
    y: tip.y + pose.T.y - originTip.y,
    z: tip.z + pose.T.z - originTip.z,
  });
  const base = { x: d.x * p.lateralGain, y: d.y * p.lateralGain, z: d.z * p.depthGain };
  for (let i = 0; i < s.length; i++) {
    const r = camToUser({ x: s[i].x - tip.x, y: s[i].y - tip.y, z: s[i].z - tip.z });
    const o = out[i] ?? (out[i] = { x: 0, y: 0, z: 0 });
    o.x = base.x + r.x * p.handScale;
    o.y = base.y + r.y * p.handScale;
    o.z = base.z + r.z * p.handScale;
  }
}

/** Ponta do indicador no referencial da webcam (m). */
export function tipInCamera(pose: HandPose): P3 {
  const t = pose.shape[TIP];
  return { x: t.x + pose.T.x, y: t.y + pose.T.y, z: t.z + pose.T.z };
}
