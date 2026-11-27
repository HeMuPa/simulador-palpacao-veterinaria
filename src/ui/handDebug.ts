import { DrawingUtils, HandLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import { INDEX_TIP } from '../app/handTracker';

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
    if (!tip) return;
    this.ctx.beginPath();
    this.ctx.arc(tip.x * w, tip.y * h, 10, 0, Math.PI * 2);
    this.ctx.strokeStyle = '#f0b35a';
    this.ctx.lineWidth = 3;
    this.ctx.stroke();
  }
}
