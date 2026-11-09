import {
  DEFAULT_BLADDER, DEFAULT_FILL, DEFAULT_KIDNEY, DEFAULT_SKIN,
  type AbdomenMaterials, type BladderParams, type TissueParams,
} from '../physics/params';

/** Tudo o que o painel de calibração controla. É o que vai no JSON exportado. */
export interface Calibration {
  version: 1;
  kidney: TissueParams;
  bladder: BladderParams;
  fill: TissueParams;
  skin: TissueParams;
  probe: { radiusMm: number; maxDepthMm: number; activationRadiusMm: number; activationHeightMm: number };
}

const STORAGE_KEY = 'palpacao-felina.calibracao.v1';

export function defaultCalibration(): Calibration {
  return {
    version: 1,
    kidney: { ...DEFAULT_KIDNEY },
    bladder: { ...DEFAULT_BLADDER },
    fill: { ...DEFAULT_FILL },
    skin: { ...DEFAULT_SKIN },
    probe: { radiusMm: 6, maxDepthMm: 10, activationRadiusMm: 40, activationHeightMm: 50 },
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
