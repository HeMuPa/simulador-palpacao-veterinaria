import {
  DEFAULT_BLADDER, DEFAULT_FILL, DEFAULT_KIDNEY, DEFAULT_SKIN,
  type AbdomenMaterials, type BladderParams, type TissueParams,
} from '../physics/params';

/** Caixa alinhada aos eixos, em coordenadas de repouso (m). */
export interface UpdateBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/**
 * Dedo virtual. `minCutoff` / `beta` / `dCutoff` são o filtro 1€ na ponta
 * MediaPipe (coordenadas normalizadas 0–1); `handMinCutoff` / `handBeta` /
 * `handDCutoff` suavizam a luva (forma 3D); `yawMinCutoff` / `yawBeta` /
 * `yawDCutoff` suavizam o yaw em profundidade (5–17). `beta` daqui não é o da lei do tecido.
 */
export interface ProbeParams {
  radiusMm: number;
  maxDepthMm: number;
  activationRadiusMm: number;
  activationHeightMm: number;
  /** Sensibilidade do movimento: escala o deslocamento da mão em todas as direções. */
  gain: number;
  /** Ganho extra só na profundidade (aproximar a mão da câmera): quanto o dedo afunda. */
  depthGain: number;
  minCutoff: number;
  beta: number;
  dCutoff: number;
  handMinCutoff: number;
  handBeta: number;
  handDCutoff: number;
  yawMinCutoff: number;
  yawBeta: number;
  yawDCutoff: number;
}

/** Tudo o que o painel de calibração controla. É o que vai no JSON exportado. */
export interface Calibration {
  version: 1;
  kidney: TissueParams;
  bladder: BladderParams;
  fill: TissueParams;
  skin: TissueParams;
  probe: ProbeParams;
  /** Ausente = volume inteiro. Preenchida no arranque a partir da AABB de repouso. */
  bounds?: UpdateBox;
}

const STORAGE_KEY = 'palpacao-felina.calibracao.v1';

export function defaultCalibration(): Calibration {
  return {
    version: 1,
    kidney: { ...DEFAULT_KIDNEY },
    bladder: { ...DEFAULT_BLADDER },
    fill: { ...DEFAULT_FILL },
    skin: { ...DEFAULT_SKIN },
    probe: {
      radiusMm: 6, maxDepthMm: 10, activationRadiusMm: 40, activationHeightMm: 50, gain: 1, depthGain: 1,
      minCutoff: 1, beta: 8, dCutoff: 1,
      handMinCutoff: 0.35, handBeta: 2, handDCutoff: 1,
      yawMinCutoff: 0.5, yawBeta: 1, yawDCutoff: 1,
    },
  };
}

export function materialsOf(cal: Calibration): AbdomenMaterials {
  return { kidney: cal.kidney, bladder: cal.bladder, fill: cal.fill, skin: cal.skin };
}

/** Junta um objeto qualquer (de arquivo ou do navegador) com os padrões, ignorando lixo. */
export function sanitize(raw: unknown): Calibration {
  const base = defaultCalibration();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<Calibration>;
  const pick = <T extends object>(def: T, src: unknown): T => {
    const out = { ...def };
    if (src && typeof src === 'object')
      for (const key of Object.keys(def) as (keyof T)[]) {
        const v = (src as T)[key];
        if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
      }
    return out;
  };
  return {
    version: 1,
    kidney: pick(base.kidney, r.kidney),
    bladder: pick(base.bladder, r.bladder),
    fill: pick(base.fill, r.fill),
    skin: pick(base.skin, r.skin),
    probe: pick(base.probe, r.probe),
    bounds: readBox(r.bounds),
  };
}

const BOX_KEYS = ['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ'] as const;

function readBox(src: unknown): UpdateBox | undefined {
  if (!src || typeof src !== 'object') return undefined;
  const o = src as Record<string, unknown>;
  const out = {} as UpdateBox;
  for (const key of BOX_KEYS) {
    const v = o[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
    out[key] = v;
  }
  return out;
}

/** Faixa mínima dos sliders da região de atualização: −100 mm a 100 mm. */
export const UPDATE_BOX_SLIDER_M = 0.1;

/** AABB dos nós de repouso (m). */
export function restAabb(rest: ArrayLike<number>, n: number): { lo: [number, number, number]; hi: [number, number, number] } {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < n; k++) {
    const o = k * 3;
    for (let c = 0; c < 3; c++) {
      const v = rest[o + c];
      if (v < lo[c]) lo[c] = v;
      if (v > hi[c]) hi[c] = v;
    }
  }
  return { lo, hi };
}

export function fullUpdateBox(lo: readonly [number, number, number], hi: readonly [number, number, number]): UpdateBox {
  return { minX: lo[0], maxX: hi[0], minY: lo[1], maxY: hi[1], minZ: lo[2], maxZ: hi[2] };
}

/** União da AABB com ±100 mm, para os sliders e o recorte salvo poderem sair um pouco do volume. */
export function updateBoxSliderRange(
  lo: readonly [number, number, number],
  hi: readonly [number, number, number],
): { lo: [number, number, number]; hi: [number, number, number] } {
  const pad = UPDATE_BOX_SLIDER_M;
  return {
    lo: [Math.min(lo[0], -pad), Math.min(lo[1], -pad), Math.min(lo[2], -pad)],
    hi: [Math.max(hi[0], pad), Math.max(hi[1], pad), Math.max(hi[2], pad)],
  };
}

/** Junta um recorte salvo com a AABB atual; eixos degenerados voltam ao volume inteiro. */
export function resolveUpdateBox(
  saved: UpdateBox | undefined,
  lo: readonly [number, number, number],
  hi: readonly [number, number, number],
): UpdateBox {
  if (!saved) return fullUpdateBox(lo, hi);
  const range = updateBoxSliderRange(lo, hi);
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  const box: UpdateBox = {
    minX: clamp(saved.minX, range.lo[0], range.hi[0]),
    maxX: clamp(saved.maxX, range.lo[0], range.hi[0]),
    minY: clamp(saved.minY, range.lo[1], range.hi[1]),
    maxY: clamp(saved.maxY, range.lo[1], range.hi[1]),
    minZ: clamp(saved.minZ, range.lo[2], range.hi[2]),
    maxZ: clamp(saved.maxZ, range.lo[2], range.hi[2]),
  };
  if (!(box.minX < box.maxX)) { box.minX = lo[0]; box.maxX = hi[0]; }
  if (!(box.minY < box.maxY)) { box.minY = lo[1]; box.maxY = hi[1]; }
  if (!(box.minZ < box.maxZ)) { box.minZ = lo[2]; box.maxZ = hi[2]; }
  return box;
}

export function boxMinMax(box: UpdateBox): { min: [number, number, number]; max: [number, number, number] } {
  return {
    min: [box.minX, box.minY, box.minZ],
    max: [box.maxX, box.maxY, box.maxZ],
  };
}

export function loadCalibration(): Calibration {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    return text ? sanitize(JSON.parse(text)) : defaultCalibration();
  } catch {
    return defaultCalibration();
  }
}

export function saveCalibration(cal: Calibration): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cal));
  } catch {
    // navegador sem armazenamento (aba anônima etc.): segue só em memória
  }
}

export function exportCalibration(cal: Calibration): void {
  const blob = new Blob([JSON.stringify(cal, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `calibracao-palpacao-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function importCalibration(file: File): Promise<Calibration> {
  return sanitize(JSON.parse(await file.text()));
}
