import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { OneEuro3 } from './oneEuro';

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

const WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const MODEL_PATH =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export type HandStatus = 'idle' | 'requesting' | 'denied' | 'error' | 'running';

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
  fingertip: Fingertip | null = null;
  origin: Fingertip | null = null;
  status: HandStatus = 'idle';
  errorDetail = '';

  /** Filtro 1€ (Hz / adimensional). Coordenadas normalizadas da ponta e vãos em px. */
  minCutoff = 1;
  beta = 8;
  dCutoff = 1;

  private landmarker: HandLandmarker | null = null;
  private lastVideoTime = -1;
  private stream: MediaStream | null = null;
  private readonly tipFilter = new OneEuro3();
  private readonly spanFilter = new OneEuro3();
  private readonly filteredTip: Fingertip = { x: 0, y: 0, z: 0 };
  private readonly filteredSpans = { x: 0, y: 0, z: 0 };
  private restSpans: [number, number, number] | null = null;

  constructor(readonly video: HTMLVideoElement) {}

  setFilterParams(minCutoff: number, beta: number, dCutoff: number): void {
    if (Number.isFinite(minCutoff) && minCutoff > 0) this.minCutoff = minCutoff;
    if (Number.isFinite(beta) && beta >= 0) this.beta = beta;
    if (Number.isFinite(dCutoff) && dCutoff > 0) this.dCutoff = dCutoff;
  }

  async start(): Promise<void> {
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

    try {
      const vision = await FilesetResolver.forVisionTasks(WASM_PATH);
      this.landmarker = await this.createLandmarker(vision, 'GPU')
        ?? await this.createLandmarker(vision, 'CPU');
      if (!this.landmarker) throw new Error('HandLandmarker indisponível');
      this.status = 'running';
    } catch (err) {
      this.status = 'error';
      this.errorDetail = err instanceof Error ? err.message : String(err);
      this.stopStream();
    }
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
      this.landmarks = hand;
      const tip = hand[INDEX_TIP];
      const spans = palmSpansPx(hand, this.video.videoWidth, this.video.videoHeight);
      if (!tip || !spans) {
        this.dropHand();
        return;
      }
      const t = performance.now() * 0.001;
      this.tipFilter.filter(
        tip.x, tip.y, 0, t,
        this.minCutoff, this.beta, this.dCutoff,
        this.filteredTip,
      );
      this.spanFilter.filter(
        spans[0], spans[1], spans[2], t,
        this.minCutoff, this.beta, this.dCutoff,
        this.filteredSpans,
      );
      const rho = this.restSpans
        ? palmScaleRatio(
          [this.filteredSpans.x, this.filteredSpans.y, this.filteredSpans.z],
          this.restSpans,
        )
        : 1;
      this.filteredTip.z = 1 - rho;
      this.fingertip = this.filteredTip;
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
    this.restSpans = spans;
    this.filteredTip.z = 0;
    this.origin = { x: this.fingertip.x, y: this.fingertip.y, z: 0 };
    return true;
  }

  describe(): string {
    switch (this.status) {
      case 'requesting':
      case 'idle':
        return 'Ligando câmera…';
      case 'denied':
        return 'Sem permissão da câmera. Permita o acesso e recarregue.';
      case 'error':
        return this.errorDetail
          ? `Não foi possível ligar a câmera (${this.errorDetail}).`
          : 'Não foi possível ligar a câmera.';
      case 'running':
        return this.fingertip ? 'Mão detectada' : 'Câmera pronta — mostre a mão';
    }
  }

  private async createLandmarker(
    vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
    delegate: 'GPU' | 'CPU',
  ): Promise<HandLandmarker | null> {
    try {
      return await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate },
        runningMode: 'VIDEO',
        numHands: 1,
      });
    } catch {
      return null;
    }
  }

  private dropHand(): void {
    this.landmarks = null;
    this.fingertip = null;
    this.tipFilter.reset();
    this.spanFilter.reset();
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
