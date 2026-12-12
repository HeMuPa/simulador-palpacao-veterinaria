import type { ViewMode } from '../app/organs';
import { defaultCalibration } from '../app/calibration';

export type ViewPreset = 'gato' | 'raiox' | 'orgaos';
export type ToggleName = 'fur' | 'strain' | 'measurements' | 'oit' | 'nodes' | 'clipPlanes';

/** O que ver: cada predefinição fixa o modo de todos os grupos de visualização. */
export const VIEW_PRESETS: Record<ViewPreset, { label: string; title: string; modes: Record<string, ViewMode> }> = {
  gato: {
    label: 'Gato',
    title: 'O gato como na consulta: os órgãos ficam sob a pele.',
    modes: { cat: 'opaco', kidneys: 'opaco', bladder: 'opaco', skin: 'oculto', liver: 'translucido', stomach: 'translucido', intestines: 'translucido', pancreas: 'oculto' },
  },
  raiox: {
    label: 'Raio-X',
    // 'translucido' no gato = material de raio-X (só o contorno aparece); sem as vísceras de contexto
    title: 'O gato vira um contorno transparente: veja os rins e a bexiga enquanto palpa.',
    modes: { cat: 'translucido', kidneys: 'opaco', bladder: 'opaco', skin: 'oculto', liver: 'oculto', stomach: 'oculto', intestines: 'oculto', pancreas: 'oculto' },
  },
  orgaos: {
    label: 'Órgãos',
    title: 'Só os órgãos palpáveis: rins e bexiga.',
    modes: { cat: 'oculto', kidneys: 'opaco', bladder: 'opaco', skin: 'oculto', liver: 'oculto', stomach: 'oculto', intestines: 'oculto', pancreas: 'oculto' },
  },
};

/** Cenário clínico: enchimento da bexiga (a média é o padrão do modelo). */
export const BLADDER_PRESETS: { label: string; fullness: number }[] = [
  { label: 'Vazia', fullness: 0.1 },
  { label: 'Média', fullness: defaultCalibration().bladder.fullness },
  { label: 'Cheia', fullness: 1 },
];

export const TOGGLE_DEFAULTS: Record<ToggleName, boolean> = {
  fur: true, strain: true, measurements: false, oit: true, nodes: false, clipPlanes: false,
};

/** Estado da interface lembrado entre visitas (não é calibração). */
export interface UiState {
  view: ViewPreset | 'personalizado';
  toggles: Record<ToggleName, boolean>;
  /** Seção "Avançado" das configurações aberta. */
  advancedOpen: boolean;
}

const UI_KEY = 'palpacao-felina.interface.v2';

export function defaultUi(): UiState {
  return { view: 'gato', toggles: { ...TOGGLE_DEFAULTS }, advancedOpen: false };
}

export function loadUi(): UiState {
  const ui = defaultUi();
  try {
    const raw = JSON.parse(localStorage.getItem(UI_KEY) ?? 'null') as Partial<UiState> | null;
    if (raw?.view && (raw.view in VIEW_PRESETS || raw.view === 'personalizado')) ui.view = raw.view;
    for (const k of Object.keys(TOGGLE_DEFAULTS) as ToggleName[])
      if (typeof raw?.toggles?.[k] === 'boolean') ui.toggles[k] = raw.toggles[k];
    ui.advancedOpen = raw?.advancedOpen === true;
  } catch { /* sem armazenamento: padrões */ }
  return ui;
}

export function saveUi(ui: UiState): void {
  try { localStorage.setItem(UI_KEY, JSON.stringify(ui)); } catch { /* só não lembra */ }
}
