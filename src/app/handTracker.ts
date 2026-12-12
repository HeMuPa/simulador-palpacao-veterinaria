import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { outOfPlaneYaw, signedKnucklePx, type P3 } from './handPlace';
import { OneEuro3, OneEuroAngle } from './oneEuro';

/** Ponta do indicador (MediaPipe Hands). */
export const INDEX_TIP = 8;
export const WRIST = 0;
export const INDEX_MCP = 5;
export const PINKY_MCP = 17;
/** Palma rígida: punho–indicador, punho–mínimo, largura da palma. */
export const PALM_EDGES = [
  [WRIST, INDEX_MCP],
  [WRIST, PINKY_MCP],
  [INDEX_MCP, PINKY_MCP],
] as const;

/** Abaixo disto um comprimento de Recentrar não entra no máx. das razões. */
export const MIN_PALM_SPAN_PX = 2;
/** |cos(yRot)| abaixo disto: palma de perfil (~70°–110°); 5–17 colapsa e L/R é ambíguo. */
export const PROFILE_COS_EPS = 0.35;

/**
 * Arquivos do MediaPipe: primeiro os do próprio app (o WASM vem de node_modules pelo
 * plugin em vite.config.ts; o modelo está em public/assets/mediapipe), depois a CDN.
 * Assim a câmera não depende da rede a cada abertura (a falha "HandLandmarker
 * indisponível" era o download do modelo de 7,8 MB caindo).
 */
const BASE = import.meta.env.BASE_URL;
const SOURCES = [
  { wasm: `${BASE}mediapipe/wasm`, model: `${BASE}assets/mediapipe/hand_landmarker.task` },
  {
    wasm: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm',
    model: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  },
];

export type HandStatus = 'idle' | 'requesting' | 'denied' | 'error' | 'running';
/** Situação resumida para a interface. */
export type HandPhase = 'carregando' | 'bloqueada' | 'erro' | 'sem-mao' | 'mao';
export type HandSide = 'right' | 'left';

export interface Fingertip {
  x: number;
  y: number;
  z: number;
}

/**
 * Webcam + HandLandmarker. `detect()` só roda quando o relógio do vídeo avança.
 * Origem (recenter) é a ponta do indicador e os três vãos da palma nesse instante.
 * `fingertip.z` é 1 − ρ, com ρ = máx. das razões de vão (aproxima Z₀/Z).
 */
export class HandTracker {
  landmarks: NormalizedLandmark[] | null = null;
  /** worldLandmarks da mão (m, centrados na mão). null se o MediaPipe não os der. */
  shape: P3[] | null = null;
  side: HandSide | null = null;
  fingertip: Fingertip | null = null;
  origin: Fingertip | null = null;
  /** Yaw em profundidade (rad), 0 em Recentrar. */
  yRot = 0;
  status: HandStatus = 'idle';
  errorDetail = '';

  /** Filtro 1€ da ponta (Hz / adimensional). */
  minCutoff = 1;
  beta = 8;
  dCutoff = 1;
  /** Filtro 1€ da luva (forma 3D). Mais baixo = palma mais estável. */
  handMinCutoff = 0.35;
  handBeta = 2;
  handDCutoff = 1;
  /** Filtro 1€ do yaw em profundidade (5–17). */
  yawMinCutoff = 0.5;
  yawBeta = 1;
  yawDCutoff = 1;

  private landmarker: HandLandmarker | null = null;
  private lastVideoTime = -1;
  private stream: MediaStream | null = null;
  private readonly imgFilters = Array.from({ length: 21 }, () => new OneEuro3());
  private readonly shapeFilters = Array.from({ length: 21 }, () => new OneEuro3());
  private readonly spanFilter = new OneEuro3();
  private readonly yRotFilter = new OneEuroAngle();
  private readonly filteredImg: NormalizedLandmark[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0, visibility: 1 }));
  private readonly filteredShape: P3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  private readonly filteredTip: Fingertip = { x: 0, y: 0, z: 0 };
  private readonly filteredSpans = { x: 0, y: 0, z: 0 };
  private restSpans: [number, number, number] | null = null;
  private restSigned517: number | null = null;
  private yRotSign = 1;
  /** Lado travado deste track; null = ainda não saiu do perfil. */
  private settledSide: HandSide | null = null;

  constructor(readonly video: HTMLVideoElement) {}

  setFilterParams(
    minCutoff: number, beta: number, dCutoff: number,
    handMinCutoff?: number, handBeta?: number, handDCutoff?: number,
    yawMinCutoff?: number, yawBeta?: number, yawDCutoff?: number,
  ): void {
    if (Number.isFinite(minCutoff) && minCutoff > 0) this.minCutoff = minCutoff;
    if (Number.isFinite(beta) && beta >= 0) this.beta = beta;
    if (Number.isFinite(dCutoff) && dCutoff > 0) this.dCutoff = dCutoff;
    if (handMinCutoff !== undefined && Number.isFinite(handMinCutoff) && handMinCutoff > 0)
      this.handMinCutoff = handMinCutoff;
    if (handBeta !== undefined && Number.isFinite(handBeta) && handBeta >= 0)
      this.handBeta = handBeta;
    if (handDCutoff !== undefined && Number.isFinite(handDCutoff) && handDCutoff > 0)
      this.handDCutoff = handDCutoff;
    if (yawMinCutoff !== undefined && Number.isFinite(yawMinCutoff) && yawMinCutoff > 0)
      this.yawMinCutoff = yawMinCutoff;
    if (yawBeta !== undefined && Number.isFinite(yawBeta) && yawBeta >= 0)
      this.yawBeta = yawBeta;
    if (yawDCutoff !== undefined && Number.isFinite(yawDCutoff) && yawDCutoff > 0)
      this.yawDCutoff = yawDCutoff;
  }

  get phase(): HandPhase {
    switch (this.status) {
      case 'idle':
      case 'requesting': return 'carregando';
      case 'denied': return 'bloqueada';
      case 'error': return 'erro';
      case 'running': return this.fingertip ? 'mao' : 'sem-mao';
    }
  }

  async start(): Promise<void> {
    if (this.status === 'requesting' || this.status === 'running') return;
    this.stopStream();
    this.landmarker?.close();
    this.landmarker = null;
    this.status = 'requesting';
    this.errorDetail = '';
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    } catch (err) {
      this.status = err instanceof DOMException && err.name === 'NotAllowedError' ? 'denied' : 'error';
      this.errorDetail = err instanceof Error ? err.message : String(err);
      return;
    }
    this.video.srcObject = this.stream;
    this.video.playsInline = true;
    this.video.muted = true;
    await this.video.play();

    const errors: string[] = [];
    for (const src of SOURCES) {
      try {
        const vision = await FilesetResolver.forVisionTasks(src.wasm);
        this.landmarker = await this.createLandmarker(vision, src.model, 'GPU', errors)
          ?? await this.createLandmarker(vision, src.model, 'CPU', errors);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
      if (this.landmarker) break;
    }
    if (this.landmarker) {
      this.status = 'running';
      return;
    }
    this.status = 'error';
    this.errorDetail = errors.at(-1) ?? 'modelo de mão indisponível';
    this.stopStream();
  }

  detect(): void {
    const lm = this.landmarker;
    if (!lm || this.status !== 'running' || this.video.readyState < 2) return;
    if (this.video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = this.video.currentTime;
    try {
      const result = lm.detectForVideo(this.video, performance.now());
      const hand = result.landmarks[0];
      if (!hand?.length) {
        this.dropHand();
        return;
      }
      const label = result.handedness?.[0]?.[0]?.categoryName ?? '';
      const detected: HandSide = label.toLowerCase().startsWith('left') ? 'left' : 'right';
      const spans = palmSpansPx(hand, this.video.videoWidth, this.video.videoHeight);
      if (!hand[INDEX_TIP] || !spans) {
        this.dropHand();
        return;
      }
      const t = performance.now() * 0.001;
      const n = Math.min(hand.length, 21);
      const fCut = this.minCutoff, fBeta = this.beta, fD = this.dCutoff;
      const hCut = this.handMinCutoff, hBeta = this.handBeta, hD = this.handDCutoff;
      for (let i = 0; i < n; i++) {
        const q = hand[i];
        const finger = i === INDEX_TIP;
        this.imgFilters[i].filter(
          q.x, q.y, q.z, t,
          finger ? fCut : hCut, finger ? fBeta : hBeta, finger ? fD : hD,
          this.filteredImg[i],
        );
        this.filteredImg[i].visibility = q.visibility ?? 1;
      }
      this.landmarks = this.filteredImg;
      const world = result.worldLandmarks?.[0];
      if (world?.length === hand.length) {
        for (let i = 0; i < n; i++) {
          const q = world[i];
          this.shapeFilters[i].filter(q.x, q.y, q.z, t, hCut, hBeta, hD, this.filteredShape[i]);
        }
        this.shape = this.filteredShape;
      } else {
        this.shape = null;
      }
      this.spanFilter.filter(
        spans[0], spans[1], spans[2], t,
        fCut, fBeta, fD,
        this.filteredSpans,
      );
      const rho = this.restSpans
        ? palmScaleRatio(
          [this.filteredSpans.x, this.filteredSpans.y, this.filteredSpans.z],
          this.restSpans,
        )
        : 1;
      const tip = this.filteredImg[INDEX_TIP];
      this.filteredTip.x = tip.x;
      this.filteredTip.y = tip.y;
      this.filteredTip.z = 1 - rho;
      this.fingertip = this.filteredTip;
      const restS = this.restSigned517;
      const rest = this.restSpans;
      if (rest && restS !== null && rest[0] >= MIN_PALM_SPAN_PX && rest[1] >= MIN_PALM_SPAN_PX) {
        const signed = signedKnucklePx(this.filteredImg, this.video.videoWidth, this.video.videoHeight);
        const raw = outOfPlaneYaw(
          signed, restS, rho,
          this.filteredSpans.x / rest[0], this.filteredSpans.y / rest[1],
          this.yRotSign,
        );
        const s = Math.sin(raw);
        if (Math.abs(s) > 0.1) this.yRotSign = s > 0 ? 1 : -1;
        this.yRot = this.yRotFilter.filter(
          raw, t, this.yawMinCutoff, this.yawBeta, this.yawDCutoff,
        );
      } else {
        this.yRot = 0;
      }
      const resolved = resolveHandSide(detected, this.settledSide, this.yRot);
      this.side = resolved.side;
      this.settledSide = resolved.settled;
    } catch {
      // quadro inválido (vídeo ainda sem pixels, timestamp repetido, etc.)
    }
  }

  /** Define a ponta e os vãos da palma atuais como origem. Falso se não houver mão. */
  recenter(): boolean {
    if (!this.fingertip) return false;
    const spans: [number, number, number] = [
      this.filteredSpans.x, this.filteredSpans.y, this.filteredSpans.z,
    ];
    if (!spans.every((s) => s >= MIN_PALM_SPAN_PX)) return false;
    const signed = signedKnucklePx(this.filteredImg, this.video.videoWidth, this.video.videoHeight);
    if (Math.abs(signed) < MIN_PALM_SPAN_PX) return false;
    this.restSpans = spans;
    this.restSigned517 = signed;
    this.yRot = 0;
    this.yRotSign = 1;
    this.yRotFilter.reset();
    this.filteredTip.z = 0;
    this.origin = { x: this.fingertip.x, y: this.fingertip.y, z: 0 };
    return true;
  }

  /** Frase curta para o usuário (o detalhe técnico fica em errorDetail). */
  describe(): string {
    switch (this.phase) {
      case 'carregando': return 'Ligando a câmera…';
      case 'bloqueada': return 'O navegador bloqueou a câmera';
      case 'erro': return 'Não foi possível iniciar a câmera';
      case 'sem-mao': return 'Mostre a mão para a câmera';
      case 'mao': return 'Mão detectada';
    }
  }

  private async createLandmarker(
    vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
    model: string,
    delegate: 'GPU' | 'CPU',
    errors: string[],
  ): Promise<HandLandmarker | null> {
    try {
      return await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: model, delegate },
        runningMode: 'VIDEO',
        numHands: 1,
      });
    } catch (err) {
      errors.push(`${delegate}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private dropHand(): void {
    this.landmarks = null;
    this.shape = null;
    this.side = null;
    this.settledSide = null;
    this.fingertip = null;
    this.yRot = 0;
    for (const f of this.imgFilters) f.reset();
    for (const f of this.shapeFilters) f.reset();
    this.spanFilter.reset();
    this.yRotFilter.reset();
  }

  private stopStream(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }
}

/**
 * Deslocamento espelhado (selfie): +x direita da tela, +y para cima, +z para
 * dentro da cena (mão se aproximando da webcam). x/y em fração do quadro;
 * z é ρ − 1 (ρ = máx. das razões de vão da palma). Já multiplicados pelo ganho.
 */
export function fingertipDelta(tip: Fingertip, origin: Fingertip, gain: number): Fingertip {
  return {
    x: (origin.x - tip.x) * gain,
    y: (origin.y - tip.y) * gain,
    z: (origin.z - tip.z) * gain,
  };
}

/** Distância em pixels entre dois landmarks normalizados (x,y ∈ [0,1]). */
export function pixelSpan(
  a: { x: number; y: number },
  b: { x: number; y: number },
  width: number,
  height: number,
): number {
  return Math.hypot((a.x - b.x) * width, (a.y - b.y) * height);
}

export function palmSpansPx(
  hand: readonly { x: number; y: number }[],
  width: number,
  height: number,
): [number, number, number] | null {
  if (!(width > 0 && height > 0)) return null;
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < PALM_EDGES.length; i++) {
    const [ia, ib] = PALM_EDGES[i]!;
    const a = hand[ia], b = hand[ib];
    if (!a || !b) return null;
    out[i] = pixelSpan(a, b, width, height);
  }
  return out;
}

/**
 * Lateralidade estável: um track novo de perfil pode oscilar; fora disso
 * trava no lado detectado até perder a mão. Não altera yRot.
 */
export function resolveHandSide(
  detected: HandSide,
  settled: HandSide | null,
  yRot: number,
): { side: HandSide; settled: HandSide | null } {
  if (settled) return { side: settled, settled };
  if (Math.abs(Math.cos(yRot)) < PROFILE_COS_EPS) return { side: detected, settled: null };
  return { side: detected, settled: detected };
}

/**
 * Razão de escala aparente: máximo de s/s₀. Arestas encurtadas pela perspectiva
 * caem abaixo das outras e são rejeitadas.
 */
export function palmScaleRatio(spans: readonly number[], rest: readonly number[]): number {
  let rho = 0;
  const n = Math.min(spans.length, rest.length);
  for (let i = 0; i < n; i++) {
    const s0 = rest[i]!;
    if (s0 < MIN_PALM_SPAN_PX) continue;
    rho = Math.max(rho, spans[i]! / s0);
  }
  return rho > 0 ? rho : 1;
}
