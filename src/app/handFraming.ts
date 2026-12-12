/**
 * Enquadramento da mão na câmera, para o guia da tela inicial (e o aviso de mão inclinada
 * durante o uso).
 *
 * A posição de partida importa: o Recentrar fixa a origem ali, e apertar o gato é
 * aproximar a mão da câmera a partir dela. A profundidade é estimada pelo tamanho da
 * palma na imagem, então:
 * - a mão precisa estar aberta (a ponta do indicador é o dedo virtual);
 * - a palma precisa estar de frente para a câmera: inclinada, ela encolhe na imagem e o
 *   simulador entenderia que a mão se afastou;
 * - começando perto demais não sobra espaço para aproximar; longe demais, o detector perde
 *   precisão; na borda da imagem o rastreamento falha.
 */

export type Framing =
  | 'sem-mao' | 'borda' | 'fechada' | 'inclinada' | 'girada' | 'longe' | 'perto' | 'fora-do-centro' | 'ok';

type P2 = { x: number; y: number };
type P3 = { x: number; y: number; z: number };

/** Margem da borda da imagem (fração) a partir da qual a mão está "saindo". */
const EDGE = 0.03;
/**
 * Comprimento da palma (pulso → base do dedo médio, corrigido da inclinação) como fração
 * da altura da imagem. A mão inteira tem ~2 palmas, então 0,30 é a mão ocupando ~60% da
 * altura: ainda sobra espaço para aproximá-la ~50% antes de sair da imagem. Abaixo de
 * 0,13 (mão em menos de ~25% da altura) o detector perde precisão. A faixa é em fração da
 * imagem, não em centímetros, porque o que importa é o espaço que sobra no quadro (e isso
 * não depende do ângulo de visão de cada câmera).
 */
export const PALM_MIN = 0.13;
export const PALM_MAX = 0.3;
/** Inclinação máxima da palma em relação à câmera na tela inicial (graus). */
export const TILT_MAX_DEG = 35;
/** Acima disto, durante o uso, o indicador da mão avisa para endireitar (graus). */
export const TILT_WARN_DEG = 50;
/** Mão em pé: giro máximo do pulso → base do dedo médio em relação à vertical (graus). */
export const ROLL_MAX_DEG = 40;
/** Dedo esticado: dobra máxima entre o primeiro segmento e o resto do dedo (graus). */
export const FINGER_BEND_MAX_DEG = 50;
/** Afastamento máximo do centro da mão em relação ao centro da imagem (fração). */
const CENTER_X = 0.24;
const CENTER_Y = 0.26;

const WRIST = 0;
const INDEX_MCP = 5;
const MIDDLE_MCP = 9;
const PINKY_MCP = 17;
/** Base, junta do meio e ponta: indicador, médio, anelar, mínimo. */
const FINGERS: readonly (readonly [number, number, number])[] = [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]];

/** O que foi medido na mão (para as dicas e a lista de checagens da tela inicial). */
export interface HandCheck {
  /** Algum ponto na borda da imagem. */
  edge: boolean;
  /** Quantos dedos (indicador, médio, anelar, mínimo) estão esticados. */
  openFingers: number;
  /** O indicador está esticado (a ponta dele é o dedo virtual). */
  indexOpen: boolean;
  /** Inclinação da palma em relação à câmera (graus), ou null sem a forma 3D. */
  tiltDeg: number | null;
  /** Giro no plano da imagem (graus; 0 = dedos para cima). */
  rollDeg: number;
  /**
   * Comprimento da palma como fração da altura da imagem. Com a forma 3D, corrigido da
   * inclinação (o tamanho que teria de frente para a câmera).
   */
  palm: number;
  /** Centro da mão menos o centro da imagem (frações). */
  offX: number;
  offY: number;
}

const aspectOr = (aspect: number) => (Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9);

/**
 * Mede a mão a partir dos landmarks normalizados (x, y ∈ [0, 1]), da razão largura/altura
 * do vídeo e, se houver, dos worldLandmarks (forma 3D da mão, em metros).
 */
export function measureHand(
  landmarks: readonly P2[] | null | undefined,
  aspect: number,
  world?: readonly P3[] | null,
): HandCheck | null {
  if (!landmarks || landmarks.length < 21) return null;
  const a = aspectOr(aspect);
  // imagem em unidades da altura (x corrigido pela proporção do vídeo)
  const img: P3[] = landmarks.map((p) => ({ x: p.x * a, y: p.y, z: 0 }));
  let edge = false, cx = 0, cy = 0;
  for (const p of landmarks) {
    if (p.x < EDGE || p.x > 1 - EDGE || p.y < EDGE || p.y > 1 - EDGE) edge = true;
    cx += p.x;
    cy += p.y;
  }
  const w3 = world && world.length >= 21 ? world : null;
  // dedos pela forma 3D (não depende de como a mão está virada); sem ela, pela imagem
  const shape: readonly P3[] = w3 ?? img;
  let openFingers = 0, indexOpen = false;
  FINGERS.forEach(([mcp, pip, tip], k) => {
    if (bendDeg(shape[mcp], shape[pip], shape[tip]) > FINGER_BEND_MAX_DEG) return;
    openFingers++;
    if (k === 0) indexOpen = true;
  });
  const w = img[WRIST], m = img[MIDDLE_MCP];
  return {
    edge,
    openFingers,
    indexOpen,
    tiltDeg: w3 ? palmTiltDeg(img, w3) : null,
    rollDeg: Math.abs(Math.atan2(m.x - w.x, w.y - m.y)) * (180 / Math.PI),
    palm: w3 ? uprightPalm(img, w3) : dist(w, m),
    offX: cx / landmarks.length - 0.5,
    offY: cy / landmarks.length - 0.5,
  };
}

/** Mão aberta o bastante: indicador esticado e pelo menos 3 dos 4 dedos. */
export const isOpen = (c: HandCheck) => c.indexOpen && c.openFingers >= 3;
export const isFacing = (c: HandCheck) => c.tiltDeg === null || c.tiltDeg <= TILT_MAX_DEG;
export const isUpright = (c: HandCheck) => c.rollDeg <= ROLL_MAX_DEG;
export const isGoodDistance = (c: HandCheck) => c.palm >= PALM_MIN && c.palm <= PALM_MAX;
export const isCentered = (c: HandCheck) => Math.abs(c.offX) <= CENTER_X && Math.abs(c.offY) <= CENTER_Y;

/** A primeira coisa a corrigir, na ordem em que mais atrapalha. */
export function framingOf(c: HandCheck | null): Framing {
  if (!c) return 'sem-mao';
  if (c.edge) return 'borda';
  if (!isOpen(c)) return 'fechada';
  if (!isFacing(c)) return 'inclinada';
  if (!isUpright(c)) return 'girada';
  if (c.palm < PALM_MIN) return 'longe';
  if (c.palm > PALM_MAX) return 'perto';
  if (!isCentered(c)) return 'fora-do-centro';
  return 'ok';
}

export function assessFraming(
  landmarks: readonly P2[] | null | undefined,
  aspect: number,
  world?: readonly P3[] | null,
): Framing {
  return framingOf(measureHand(landmarks, aspect, world));
}

/**
 * Inclinação da palma em relação à câmera, pelo encurtamento na imagem. Com a palma de
 * frente, a escala imagem/tamanho real é a mesma na largura (base do indicador ↔ base do
 * mindinho) e no comprimento (pulso ↔ base do médio). Virada para o lado, a largura
 * encurta; inclinada para frente ou para trás, o comprimento. A razão entre as duas escalas
 * é o cosseno do ângulo. Usa só comprimentos da forma 3D (estáveis), não a profundidade
 * de cada ponto (a parte menos confiável da estimativa de uma câmera só).
 * `img` em unidades da altura da imagem (x já corrigido pela proporção).
 */
export function palmTiltDeg(img: readonly P3[], world: readonly P3[]): number | null {
  const ww = dist(world[INDEX_MCP], world[PINKY_MCP]), wl = dist(world[WRIST], world[MIDDLE_MCP]);
  const iw = dist(img[INDEX_MCP], img[PINKY_MCP]), il = dist(img[WRIST], img[MIDDLE_MCP]);
  if (!(ww > 1e-6 && wl > 1e-6 && iw > 1e-6 && il > 1e-6)) return null;
  const sw = iw / ww, sl = il / wl;
  return Math.acos(Math.min(sw, sl) / Math.max(sw, sl)) * (180 / Math.PI);
}

/**
 * Comprimento da palma na imagem como se ela estivesse de frente: a maior das escalas
 * imagem/real (largura ou comprimento; a inclinação só encurta) vezes o comprimento real.
 * Assim, inclinar a mão não parece "afastar".
 */
function uprightPalm(img: readonly P3[], world: readonly P3[]): number {
  const il = dist(img[WRIST], img[MIDDLE_MCP]);
  const ww = dist(world[INDEX_MCP], world[PINKY_MCP]), wl = dist(world[WRIST], world[MIDDLE_MCP]);
  if (!(ww > 1e-6 && wl > 1e-6)) return il;
  return Math.max(il, (dist(img[INDEX_MCP], img[PINKY_MCP]) * wl) / ww);
}

/** Dobra do dedo (graus): ângulo entre base → junta do meio e junta do meio → ponta. */
function bendDeg(mcp: P3, pip: P3, tip: P3): number {
  const ax = pip.x - mcp.x, ay = pip.y - mcp.y, az = pip.z - mcp.z;
  const bx = tip.x - pip.x, by = tip.y - pip.y, bz = tip.z - pip.z;
  const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
  if (la < 1e-9 || lb < 1e-9) return 180;
  const c = (ax * bx + ay * by + az * bz) / (la * lb);
  return Math.acos(Math.max(-1, Math.min(1, c))) * (180 / Math.PI);
}

function dist(p: P3, q: P3): number {
  return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
}

/** Comprimento da palma como fração da altura da imagem (cresce ao aproximar a mão). */
export function palmSize(landmarks: readonly P2[] | null | undefined, aspect: number): number | null {
  if (!landmarks || landmarks.length < 21) return null;
  const a = aspectOr(aspect);
  const w = landmarks[WRIST], m = landmarks[MIDDLE_MCP];
  return Math.hypot((w.x - m.x) * a, w.y - m.y);
}

/**
 * Posição (0 = longe, 1 = perto) de um tamanho de palma no medidor, em escala log, com a
 * faixa boa (PALM_MIN–PALM_MAX) centrada entre 30% e 70%.
 */
export function gaugePosition(palm: number): number {
  if (!(palm > 0)) return 0;
  const center = Math.sqrt(PALM_MIN * PALM_MAX);
  const t = 0.5 + (0.4 * Math.log(palm / center)) / Math.log(PALM_MAX / PALM_MIN);
  return Math.min(1, Math.max(0, t));
}

/** Frase curta para o usuário. */
export const FRAMING_HINT: Record<Framing, string> = {
  'sem-mao': 'Mostre a mão aberta, com a palma de frente para a câmera',
  borda: 'Sua mão está saindo da imagem: traga-a para o centro',
  fechada: 'Abra a mão: estique os dedos, principalmente o indicador',
  inclinada: 'Deixe a palma de frente para a câmera, sem virar a mão de lado nem inclinar para trás',
  girada: 'Deixe a mão em pé, com os dedos apontando para cima',
  longe: 'Aproxime um pouco a mão da câmera',
  perto: 'Afaste um pouco a mão: você vai precisar de espaço para aproximá-la ao apertar',
  'fora-do-centro': 'Leve a mão mais para o centro da imagem',
  ok: 'Ótimo! Comece com a mão nesta posição',
};
