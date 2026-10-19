import type { CurvePoint } from '../app/palpation';

const fmt = (v: number, d = 1) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });

/** Gráfico força × profundidade da palpação atual e da anterior. */
export function drawForceGraph(canvas: HTMLCanvasElement, current: CurvePoint[], previous: CurvePoint[], maxDepthMm: number): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const pad = { l: 36, r: 10, t: 10, b: 28 };
  const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
  const maxF = niceCeil(Math.max(1, ...current.map((p) => p.forceN), ...previous.map((p) => p.forceN)));
  const X = (d: number) => pad.l + (d / maxDepthMm) * pw;
  const Y = (f: number) => pad.t + ph - (f / maxF) * ph;

  // grade e eixos
  ctx.strokeStyle = '#2f3945';
  ctx.fillStyle = '#9aa6b4';
  ctx.font = '11px system-ui, sans-serif';
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const f = (maxF * i) / 4;
    ctx.beginPath(); ctx.moveTo(pad.l, Y(f)); ctx.lineTo(pad.l + pw, Y(f)); ctx.stroke();
    ctx.fillText(fmt(f), pad.l - 5, Y(f));
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const stepMm = maxDepthMm > 10 ? 5 : 2;
  for (let d = 0; d <= maxDepthMm + 1e-9; d += stepMm) ctx.fillText(String(d), X(d), pad.t + ph + 4);
  ctx.fillText('profundidade (mm)', pad.l + pw / 2, pad.t + ph + 15);
  ctx.save();
  ctx.translate(10, pad.t + ph / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = 'middle';
  ctx.fillText('força (N)', 0, 0);
  ctx.restore();

  const line = (pts: CurvePoint[], color: string, width: number) => {
    if (pts.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(X(p.depthMm), Y(p.forceN)) : ctx.moveTo(X(p.depthMm), Y(p.forceN))));
    ctx.stroke();
  };
  line(previous, '#7f8b99', 1.5);
  line(current, '#e8755a', 2.2);
}

function niceCeil(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}
