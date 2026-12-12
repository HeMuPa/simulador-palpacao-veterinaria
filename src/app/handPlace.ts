/**
 * Coloca os 21 pontos da mão na clínica sem PnP. O yaw no plano da imagem vem
 * do punho → médio; o yaw em profundidade (em torno do eixo dos dedos) vem do
 * vão 5–17. A forma dos dedos vem dos worldLandmarks (metros, relativos à mão).
 */

export interface P3 { x: number; y: number; z: number }
export interface P2 { x: number; y: number }

/** Ponta do indicador (MediaPipe Hands). */
export const TIP = 8;
const WRIST = 0;
const INDEX_MCP = 5;
const MIDDLE_MCP = 9;
const PINKY_MCP = 17;

export interface ViewBasis {
  R: P3;
  U: P3;
  F: P3;
}

const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const scale = (a: P3, s: number): P3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const dot = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: P3, b: P3): P3 => ({
  x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x,
});
const len = (a: P3) => Math.sqrt(dot(a, a));
const norm = (a: P3): P3 => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** |r05 − r017| abaixo disto: raios empatados; reusa o sinal anterior. */
const YAW_RATIO_EPS = 0.04;
/** |cos| acima disto: palma de frente; o sin residual é ruído (0 ou ±π). */
const FACE_ON_COS = 0.97;

/**
 * Referencial da palma (mesmo critério de HandSkin, osso 0): y = punho → base do médio;
 * x = eixo dos nós (indicador → mínimo), ortogonalizado; z = x × y (normal da palma).
 */
export function palmFrame(p: readonly P3[]): { x: P3; y: P3; z: P3 } | null {
  if (p.length < 21) return null;
  const y = norm(sub(p[MIDDLE_MCP], p[WRIST]));
  let ref = sub(p[PINKY_MCP], p[INDEX_MCP]);
  let x = sub(ref, scale(y, dot(ref, y)));
  if (len(x) < 1e-9) {
    ref = Math.abs(y.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
    x = sub(ref, scale(y, dot(ref, y)));
  }
  x = norm(x);
  return { x, y, z: cross(x, y) };
}

/**
 * Yaw no plano da imagem (rad): 0 = dedos para cima na tela; positivo = para a
 * direita da tela. Espelho selfie (como fingertipDelta): x da imagem invertido.
 */
export function inPlaneYaw(image: readonly P2[]): number {
  if (image.length <= MIDDLE_MCP) return 0;
  const w = image[WRIST], m = image[MIDDLE_MCP];
  const screenRight = -(m.x - w.x);
  const screenUp = -(m.y - w.y);
  if (screenRight * screenRight + screenUp * screenUp < 1e-12) return 0;
  return Math.atan2(screenRight, screenUp);
}

/**
 * 5→17 projetado no destX do plano da imagem (px). Espelho selfie como
 * inPlaneYaw: destX em (direita da tela, cima) = (cos yaw, −sin yaw).
 * Dorso para a câmera, mão direita, dedos para cima → positivo.
 */
export function signedKnucklePx(
  image: readonly P2[],
  width: number,
  height: number,
): number {
  if (image.length <= PINKY_MCP || !(width > 0 && height > 0)) return 0;
  const a = image[INDEX_MCP], b = image[PINKY_MCP];
  if (!a || !b) return 0;
  const yaw = inPlaneYaw(image);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const sr = -(b.x - a.x) * width;
  const su = -(b.y - a.y) * height;
  return sr * c + su * (-s);
}

/**
 * Yaw em torno do eixo dos dedos (rad): 0 = palma para o gato (como em
 * Recentrar); ±π/2 = de perfil; ±π = palma para a câmera da clínica.
 * cos vem de 5–17 / (ρ · rest); o sinal de sin, de 0–5 vs 0–17 (vão maior =
 * MCP mais perto da webcam). destX da direita leva 5→17 para +R (indicador à
 * esquerda da tela), então o sinal é o oposto de (r05 − r017) para o lado que
 * se aproxima da webcam vir à câmera da clínica. `prevSign` segura o sinal
 * quando os raios empatam (perfil e palma de frente). |cos| ≈ 1 ignora o sin.
 */
export function outOfPlaneYaw(
  signed517: number,
  restSigned517: number,
  rho: number,
  r05: number,
  r017: number,
  prevSign = 1,
): number {
  if (!(rho > 0) || !(Math.abs(restSigned517) > 1e-9)) return 0;
  const cos = clamp(signed517 / (rho * restSigned517), -1, 1);
  if (Math.abs(cos) >= FACE_ON_COS) return Math.atan2(0, cos);
  const sinAbs = Math.sqrt(Math.max(0, 1 - cos * cos));
  const diff = r05 - r017;
  const sign = Math.abs(diff) < YAW_RATIO_EPS
    ? (prevSign < 0 ? -1 : 1)
    : (diff < 0 ? 1 : -1);
  return Math.atan2(sign * sinAbs, cos);
}

/**
 * Lateralidade pelos pontos 3D (referencial destro): os dedos curvam para o lado da
 * palma. > 0 = mão direita; < 0 = esquerda. Invariante a rotação rígida.
 */
export function chiralityScore(p: readonly P3[]): number {
  const c = cross(sub(p[INDEX_MCP], p[WRIST]), sub(p[PINKY_MCP], p[WRIST]));
  const l = len(c) || 1;
  const n = { x: c.x / l, y: c.y / l, z: c.z / l };
  let s = 0;
  for (const [mcp, tip] of [[5, 8], [9, 12], [13, 16], [17, 20]] as const)
    s += dot(sub(p[tip], p[mcp]), n);
  return s / Math.max(len(sub(p[MIDDLE_MCP], p[WRIST])), 1e-9);
}

/**
 * 21 pontos na clínica: yaw no plano da vista + yaw em profundidade (`yRot`,
 * em torno dos dedos); ponta do indicador em `tip`. `yRot` = 0 (Recentrar)
 * deixa a palma para o gato; ±π vira a palma para a câmera da clínica.
 * Na esquerda o 5→17 da imagem é o oposto: aplica-se −yRot para o tilt em F
 * coincidir com a direita (o eixo dos nós continua espelhado em R).
 */
export function placeHandViewLocked(
  shape: readonly P3[],
  image: readonly P2[] | null,
  tip: P3,
  view: ViewBasis,
  handScale: number,
  side: 'right' | 'left',
  out: P3[],
  yRot = 0,
): void {
  const src = palmFrame(shape);
  const n = Math.min(shape.length, 21);
  for (let i = 0; i < n; i++) out[i] ??= { x: 0, y: 0, z: 0 };
  if (!src || n < 21) {
    for (let i = 0; i < n; i++) { out[i].x = tip.x; out[i].y = tip.y; out[i].z = tip.z; }
    return;
  }
  const yaw = image ? inPlaneYaw(image) : 0;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const { R, U } = view;
  // U' = U cos + R sin; R' = R cos − U sin (dedos acompanham o yaw na tela)
  let destX = {
    x: R.x * c - U.x * s,
    y: R.y * c - U.y * s,
    z: R.z * c - U.z * s,
  };
  const destY = {
    x: U.x * c + R.x * s,
    y: U.y * c + R.y * s,
    z: U.z * c + R.z * s,
  };
  if (side === 'left') destX = scale(destX, -1);
  // z = x × y: direita → F (palma para o gato); esquerda → −F no produto,
  // mas src.z da mão esquerda é o dorso, então yRot = 0 continua palma para o gato.
  // 5→17 na imagem inverte na esquerda; −yRot faz o mesmo tilt em F.
  const destZ0 = cross(destX, destY);
  const yawDepth = side === 'left' ? -yRot : yRot;
  const cy = Math.cos(yawDepth), sy = Math.sin(yawDepth);
  // destX' = destX cosθ + destZ sinθ; destZ' = destZ cosθ − destX sinθ
  const destX0 = destX;
  destX = {
    x: destX0.x * cy + destZ0.x * sy,
    y: destX0.y * cy + destZ0.y * sy,
    z: destX0.z * cy + destZ0.z * sy,
  };
  const destZ = {
    x: destZ0.x * cy - destX0.x * sy,
    y: destZ0.y * cy - destX0.y * sy,
    z: destZ0.z * cy - destX0.z * sy,
  };
  const srcTip = shape[TIP];
  for (let i = 0; i < 21; i++) {
    const d = sub(shape[i], srcTip);
    const lx = dot(d, src.x), ly = dot(d, src.y), lz = dot(d, src.z);
    const o = out[i];
    o.x = tip.x + handScale * (lx * destX.x + ly * destY.x + lz * destZ.x);
    o.y = tip.y + handScale * (lx * destX.y + ly * destY.y + lz * destZ.y);
    o.z = tip.z + handScale * (lx * destX.z + ly * destY.z + lz * destZ.z);
  }
}

/** Translada a mão para que o ponto `index` coincida com `tip` (ponta do indicador). */
export function pinTip(points: P3[], tip: P3, index = TIP): void {
  const p = points[index];
  if (!p) return;
  const dx = tip.x - p.x, dy = tip.y - p.y, dz = tip.z - p.z;
  for (const q of points) {
    q.x += dx; q.y += dy; q.z += dz;
  }
}
