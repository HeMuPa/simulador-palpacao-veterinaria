import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { OneEuro3 } from './oneEuro';

/** Ponta do indicador (MediaPipe Hands). */
export const INDEX_TIP = 8;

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
 * Origem (recenter) é a ponta do indicador no instante do alinhamento.
 */
export class HandTracker {
  landmarks: NormalizedLandmark[] | null = null;
  fingertip: Fingertip | null = null;
  origin: Fingertip | null = null;
  status: HandStatus = 'idle';
  errorDetail = '';

  /** Filtro 1€ (Hz / adimensional). Coordenadas normalizadas da ponta. */
  minCutoff = 1;
  beta = 8;
  dCutoff = 1;

  private landmarker: HandLandmarker | null = null;
  private lastVideoTime = -1;
  private stream: MediaStream | null = null;
  private readonly tipFilter = new OneEuro3();
  private readonly filteredTip: Fingertip = { x: 0, y: 0, z: 0 };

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
        this.landmarks = null;
        this.fingertip = null;
        this.tipFilter.reset();
        return;
      }
      this.landmarks = hand;
      const tip = hand[INDEX_TIP];
      if (!tip) {
        this.fingertip = null;
        this.tipFilter.reset();
        return;
      }
      this.tipFilter.filter(
        tip.x, tip.y, tip.z, performance.now() * 0.001,
        this.minCutoff, this.beta, this.dCutoff,
        this.filteredTip,
      );
      this.fingertip = this.filteredTip;
    } catch {
      // quadro inválido (vídeo ainda sem pixels, timestamp repetido, etc.)
    }
  }

  /** Define a ponta atual como origem. Falso se não houver mão. */
  recenter(): boolean {
    if (!this.fingertip) return false;
    this.origin = { ...this.fingertip };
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

  private stopStream(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }
}

/**
 * Deslocamento espelhado (selfie): +x direita da tela, +y para cima, +z para
 * dentro da cena (mão se aproximando da webcam). Valores em fração do quadro,
 * já multiplicados pelo ganho.
 */
export function fingertipDelta(tip: Fingertip, origin: Fingertip, gain: number): Fingertip {
  return {
    x: (origin.x - tip.x) * gain,
    y: (origin.y - tip.y) * gain,
    z: (origin.z - tip.z) * gain,
  };
}
