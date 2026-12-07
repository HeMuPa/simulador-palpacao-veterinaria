import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { OneEuro3 } from './oneEuro';
import { focalPx, HandLift, HandPoseSolver, tipInCamera, type HandPose, type P3 } from './handPose';

/** Campo de visão horizontal suposto da webcam (graus). Só escala as distâncias em metros. */
export const WEBCAM_HFOV_DEG = 65;
/** Mãos detectadas ao mesmo tempo. */
export const MAX_HANDS = 2;
/**
 * No HandLandmarker (API Tasks) o rótulo 'Left'/'Right' é a mão real da pessoa, com o
 * vídeo sem espelhar (documentação do HandLandmarkerResult; conferido com gravações da
 * mão direita, rotulada 'Right'). A documentação antiga (@mediapipe/hands) supunha imagem
 * espelhada e mandava trocar; aqui não se troca.
 */
const LABEL_IS_MIRRORED = false;

export type HandSide = 'right' | 'left';

/** Uma mão acompanhada no quadro atual. */
export interface TrackedHand {
  /** Rótulo do MediaPipe ('Left'/'Right'): só serve para seguir a mesma mão entre quadros. */
  key: string;
  /** Lateralidade real (qual malha usar): rótulo do MediaPipe, corrigido (vídeo não espelhado). */
  side: HandSide;
  /** Pose 3D filtrada no referencial da webcam (m). */
  pose: HandPose;
  /** É a mão que palpa (o dedo virtual e o fluxo 2D seguem esta). */
  primary: boolean;
}

/** Estado de uma mão entre quadros (filtros e comprimentos dos ossos). */
class HandState {
  readonly solver = new HandPoseSolver();
  readonly lift = new HandLift();
  readonly tFilter = new OneEuro3();
  readonly shapeFilters = Array.from({ length: 21 }, () => new OneEuro3());
  /** Pontos 2D filtrados (normalizados) e a mão 3D reconstruída deles. */
  readonly imgFilters = Array.from({ length: 21 }, () => new OneEuro3());
  readonly img: P3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  readonly lifted: P3[] = [];
  pose: HandPose | null = null;
  /** Este quadro usou a reconstrução pelos pontos 2D (senão, os worldLandmarks). */
  usedLift = false;
  constructor(readonly side: HandSide) {}
  reset(): void {
    this.tFilter.reset();
    this.shapeFilters.forEach((f) => f.reset());
    this.imgFilters.forEach((f) => f.reset());
    this.pose = null;
  }
}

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

  /**
   * Mão principal 3D filtrada no referencial da webcam (m): translação + forma
   * (worldLandmarks). null sem mão ou sem worldLandmarks. Ver handPose.ts.
   */
  pose: HandPose | null = null;
  /** Mãos do quadro atual (até MAX_HANDS), com pose 3D. */
  hands: TrackedHand[] = [];
  /** Ponta do indicador da mão principal (referencial da webcam, m) no Recentrar. */
  poseOrigin: P3 | null = null;
  private readonly states = new Map<string, HandState>();
  private primaryKey: string | null = null;
  /** Gravação dos dados brutos do MediaPipe (diagnóstico; tecla G no app). */
  private capture: { until: number; frames: unknown[]; done: (frames: unknown[]) => void } | null = null;

  /** Grava `seconds` de quadros com os dados brutos do MediaPipe e chama `done`. */
  startCapture(seconds: number, done: (frames: unknown[]) => void): void {
    this.capture = { until: performance.now() * 0.001 + seconds, frames: [], done };
  }

  get capturing(): boolean {
    return this.capture !== null;
  }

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
      const t = performance.now() * 0.001;
      const primaryIndex = this.updateHands(result, t);
      const hand = primaryIndex >= 0 ? result.landmarks[primaryIndex] : undefined;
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
    if (this.pose) this.poseOrigin = tipInCamera(this.pose);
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
        numHands: MAX_HANDS,
      });
    } catch {
      return null;
    }
  }

  private dropHand(): void {
    this.landmarks = null;
    this.fingertip = null;
    this.hands = [];
    this.tipFilter.reset();
    this.spanFilter.reset();
    this.pose = null;
  }

  /**
   * Pose 3D de cada mão do quadro (PnP com worldLandmarks, filtrada com o mesmo 1€ da
   * ponta, em m), lateralidade por mão e escolha da principal: continua a mesma enquanto
   * estiver na imagem; se sumir, passa para a outra. Retorna o índice da principal em
   * `result` (−1 sem mão).
   */
  private updateHands(
    result: { landmarks: NormalizedLandmark[][]; worldLandmarks?: P3[][]; handedness?: { categoryName: string }[][] },
    t: number,
  ): number {
    const W = this.video.videoWidth, H = this.video.videoHeight;
    const f = focalPx(W, WEBCAM_HFOV_DEG);
    const seen = new Set<string>();
    const hands: TrackedHand[] = [];
    const indexOf = new Map<string, number>();
    result.landmarks.forEach((image, i) => {
      let key = result.handedness?.[i]?.[0]?.categoryName ?? `mao${i}`;
      if (seen.has(key)) key = `${key}#${i}`;
      seen.add(key);
      indexOf.set(key, i);
      const world = result.worldLandmarks?.[i];
      if (!world || world.length !== image.length) return;
      let st = this.states.get(key);
      if (!st) {
        const label = key.startsWith('Left') ? 'left' : 'right';
        const prior: HandSide = LABEL_IS_MIRRORED ? (label === 'left' ? 'right' : 'left') : label;
        st = new HandState(prior);
        this.states.set(key, st);
      }
      // comprimentos dos ossos: aprendidos nos quadros com a palma de frente para a câmera
      st.lift.learn(world);
      // pontos 2D filtrados; com os comprimentos aprendidos, a mão 3D vem deles (HandLift)
      image.forEach((q, k) => st.imgFilters[k].filter(q.x, q.y, q.z, t, this.minCutoff, this.beta, this.dCutoff, st.img[k]));
      st.usedLift = st.lift.lift(st.img, W, H, st.lifted);
      // a correção de profundidade pela curvatura só vale para os worldLandmarks: na mão
      // reconstruída o sentido de cada osso vem da profundidade relativa do MediaPipe, que é
      // confiável para diferenças grandes (dedos apontando para a câmera); a curvatura das
      // pontas, pequena e ruidosa, inverteria a mão inteira
      const raw = st.solver.solve(st.img, st.usedLift ? st.lifted : world, W, H, f, st.usedLift ? undefined : st.side);
      if (!raw) return;
      const pose: HandPose = st.pose ?? { T: { x: 0, y: 0, z: 0 }, shape: raw.shape.map(() => ({ x: 0, y: 0, z: 0 })) };
      st.tFilter.filter(raw.T.x, raw.T.y, raw.T.z, t, this.minCutoff, this.beta, this.dCutoff, pose.T);
      // a reconstrução já parte dos pontos 2D filtrados; os worldLandmarks crus passam pelo filtro
      if (st.usedLift) raw.shape.forEach((q, k) => { pose.shape[k].x = q.x; pose.shape[k].y = q.y; pose.shape[k].z = q.z; });
      else raw.shape.forEach((q, k) =>
        st.shapeFilters[k].filter(q.x, q.y, q.z, t, this.minCutoff, this.beta, this.dCutoff, pose.shape[k]));
      st.pose = pose;
      hands.push({ key, side: st.side, pose, primary: false });
    });
    for (const [key, st] of this.states) if (!seen.has(key)) st.reset();
    if (!this.primaryKey || !seen.has(this.primaryKey)) {
      // prefere uma mão com pose 3D; senão qualquer mão vista
      const next = hands[0]?.key ?? [...seen][0] ?? null;
      if (next !== this.primaryKey) {
        this.tipFilter.reset();
        this.spanFilter.reset();
      }
      this.primaryKey = next;
    }
    const primary = hands.find((h) => h.key === this.primaryKey);
    if (primary) primary.primary = true;
    this.hands = hands;
    this.pose = primary?.pose ?? null;
    if (this.capture) {
      const r3 = (p: P3) => [+p.x.toFixed(5), +p.y.toFixed(5), +p.z.toFixed(5)];
      this.capture.frames.push({
        t: +t.toFixed(4),
        video: [W, H],
        hands: result.landmarks.map((image, i) => {
          const label = result.handedness?.[i]?.[0]?.categoryName ?? null;
          const tracked = hands.find((h) => indexOf.get(h.key) === i);
          return {
            label,
            score: (result.handedness?.[i]?.[0] as { score?: number } | undefined)?.score ?? null,
            landmarks: image.map(r3),
            worldLandmarks: result.worldLandmarks?.[i]?.map(r3) ?? null,
            side: tracked?.side ?? null,
            lifted: tracked ? this.states.get(tracked.key)?.usedLift ?? false : false,
            primary: tracked?.primary ?? false,
            T: tracked ? r3(tracked.pose.T) : null,
          };
        }),
      });
      if (t >= this.capture.until) {
        const { frames, done } = this.capture;
        this.capture = null;
        done(frames);
      }
    }
    return this.primaryKey !== null ? indexOf.get(this.primaryKey) ?? -1 : -1;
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
