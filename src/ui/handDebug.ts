import { DrawingUtils, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { INDEX_MCP, INDEX_TIP, PINKY_MCP } from '../app/handTracker';

/** Índices da palma/ponta destacados na vista da câmera, cada um com cor própria. */
const HOVER_LABELS: readonly { index: number; color: string }[] = [
  { index: INDEX_MCP, color: '#5b9cff' },
  { index: PINKY_MCP, color: '#e85ad4' },
  { index: INDEX_TIP, color: '#f0b35a' },
];

/** Overlay 2D: esqueleto MediaPipe sobre o frame da webcam. */
export class HandDebugView {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly drawing: DrawingUtils;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly canvas: HTMLCanvasElement,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D indisponível');
    this.ctx = ctx;
    this.drawing = new DrawingUtils(ctx);
  }

  draw(landmarks: NormalizedLandmark[] | null): void {
    const w = this.video.videoWidth;
    const h = this.video.videoHeight;
    if (!w || !h) return;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.clearRect(0, 0, w, h);
    if (!landmarks) return;
    this.drawing.drawConnectors(landmarks, HandLandmarker.HAND_CONNECTIONS, {
      color: '#6cc28a',
      lineWidth: 3,
    });
    this.drawing.drawLandmarks(landmarks, {
      color: '#e8755a',
      lineWidth: 1,
      radius: 3,
    });
    const tip = landmarks[INDEX_TIP];
    if (tip) {
      this.ctx.beginPath();
      this.ctx.arc(tip.x * w, tip.y * h, 10, 0, Math.PI * 2);
      this.ctx.strokeStyle = '#f0b35a';
      this.ctx.lineWidth = 3;
      this.ctx.stroke();
    }
    this.drawHoverLabels(landmarks, w, h);
  }

  /** Números ao lado dos marcos; scaleX(-1) desfaz o espelho CSS da stage. */
  private drawHoverLabels(landmarks: NormalizedLandmark[], w: number, h: number): void {
    const ctx = this.ctx;
    ctx.font = '700 20px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';

    for (const { index, color } of HOVER_LABELS) {
      const p = landmarks[index];
      if (!p) continue;
      const x = p.x * w;
      const y = p.y * h;

      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.save();
      ctx.translate(x, y);
      ctx.scale(-1, 1);
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#0b0e12';
      ctx.fillStyle = color;
      const label = String(index);
      ctx.strokeText(label, 0, -14);
      ctx.fillText(label, 0, -14);
      ctx.restore();
    }
  }
}
