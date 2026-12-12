import type { OrganGroup, ViewMode } from '../app/organs';
import {
  defaultCalibration, exportCalibration, fullUpdateBox, importCalibration, resolveUpdateBox,
  updateBoxSliderRange, type Calibration, type UpdateBox,
} from '../app/calibration';
import {
  BLADDER_PRESETS, TOGGLE_DEFAULTS, VIEW_PRESETS, defaultUi, loadUi, saveUi,
  type ToggleName, type UiState, type ViewPreset,
} from './presets';

type Target = 'kidney' | 'bladder' | 'fill' | 'skin' | 'probe' | 'bounds';
type TissueTab = Exclude<Target, 'probe' | 'bounds'>;

interface SliderSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  log?: boolean;
  format: (v: number) => string;
  hint?: string;
}

export interface PanelCallbacks {
  onViewMode(groupId: string, mode: ViewMode): void;
  onToggle(name: ToggleName, value: boolean): void;
  onCalibration(cal: Calibration, changed: Target): void;
  onResetOrgans(): void;
  /** A predefinição de visualização mudou (para a barra do topo destacar). */
  onViewPresetChanged(id: ViewPreset | 'personalizado'): void;
  onClose(): void;
}

export interface ClipRange {
  lo: [number, number, number];
  hi: [number, number, number];
}

const num = (v: number, d: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const hz = (v: number) => `${num(v, 2)} Hz`;
const kPa = (v: number) => `${num(v / 1000, v < 10000 ? 2 : 1)} kPa`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const newton = (v: number) => `${num(v, 1)} N`;
const mm = (v: number) => `${num(v * 1000, 1)} mm`;

const TISSUE_SLIDERS: SliderSpec[] = [
  { key: 'k1', label: 'Rigidez (K1)', min: 300, max: 200000, log: true, format: kPa,
    hint: 'Escala toda a resistência ao toque. É o controle principal da calibração.' },
  { key: 'beta', label: 'Não linearidade', min: 0, max: 10, step: 0.1, format: (v) => num(v, 1),
    hint: 'Quanto o tecido endurece à medida que é deformado (termo cúbico do modelo).' },
  { key: 'epsC', label: 'Deformação crítica', min: 0.05, max: 0.6, step: 0.01, format: pct,
    hint: 'A partir desta deformação a resposta passa a ser linear.' },
  { key: 'damping', label: 'Amortecimento', min: 0.02, max: 1, step: 0.01, format: (v) => num(v, 2),
    hint: 'Baixo: acomoda rápido. Alto: resposta mais "viscosa" e lenta.' },
  { key: 'support', label: 'Fixação', min: 10, max: 30000, log: true, format: kPa,
    hint: 'Quanto o órgão resiste a sair do lugar como um todo (ligamentos, vísceras vizinhas).' },
];

const BLADDER_SLIDERS: SliderSpec[] = [
  { key: 'fullness', label: 'Enchimento', min: 0, max: 1, step: 0.01, format: pct,
    hint: 'Fração da força máxima da urina. Não muda o tamanho de repouso.' },
  { key: 'pressure', label: 'Pressão da urina', min: 1000, max: 1000000, log: true, format: kPa,
    hint: 'Resistência da urina a ser comprimida (efeito maior com a bexiga cheia).' },
  { key: 'maxUrineForce', label: 'Força máxima da urina', min: 0, max: 20, step: 0.1, format: newton,
    hint: 'Força para fora com a bexiga cheia. O enchimento aplica uma fração dela.' },
  { key: 'urethraY', label: 'Limite da uretra (Y)', min: -0.03, max: 0.03, step: 0.0005, format: mm,
    hint: 'Nós com Y de repouso acima deste plano não recebem a força da urina nem a pressão volumétrica.' },
];

const SENSITIVITY: SliderSpec = {
  key: 'gain', label: 'Sensibilidade do movimento', min: 0.25, max: 4, step: 0.05, format: (v) => `× ${num(v, 2)}`,
  hint: 'Quanto o dedo virtual anda quando você move a mão. Aumente se precisar mover muito a mão.',
};

const DEPTH: SliderSpec = {
  key: 'depthGain', label: 'Profundidade do aperto', min: 0.3, max: 4, step: 0.05, format: (v) => `× ${num(v, 2)}`,
  hint: 'Quanto o dedo afunda quando você aproxima a mão da câmera a partir da posição do Recentrar. Aumente se precisar chegar muito perto da câmera para apertar.',
};

const PROBE_SLIDERS: SliderSpec[] = [
  { key: 'minCutoff', label: 'Corte do dedo (repouso)', min: 0.1, max: 10, log: true, format: hz,
    hint: 'Filtro 1€ da ponta do indicador. Mais baixo: dedo parado mais estável. Mais alto: já reage a um movimento pequeno.' },
  { key: 'beta', label: 'Resposta do dedo', min: 0, max: 30, step: 0.1, format: (v) => num(v, 1),
    hint: 'Quanto o filtro do dedo abre quando a ponta anda. Alto: acompanha rápido; baixo: o gesto também sai suave.' },
  { key: 'dCutoff', label: 'Corte da velocidade (dedo)', min: 0.1, max: 10, log: true, format: hz,
    hint: 'Suavização da velocidade do filtro 1€ do dedo. Quase nunca precisa mudar (1 Hz).' },
  { key: 'handMinCutoff', label: 'Corte da luva (repouso)', min: 0.05, max: 10, log: true, format: hz,
    hint: 'Filtro 1€ da luva (forma 3D). Mais baixo que o do dedo: a luva não treme quando a ponta está parada.' },
  { key: 'handBeta', label: 'Resposta da luva', min: 0, max: 30, step: 0.1, format: (v) => num(v, 1),
    hint: 'Quanto o filtro da luva abre quando a mão anda. Mais baixo que o do dedo deixa a palma mais estável.' },
  { key: 'handDCutoff', label: 'Corte da velocidade (luva)', min: 0.1, max: 10, log: true, format: hz,
    hint: 'Suavização da velocidade do filtro 1€ da luva. Quase nunca precisa mudar (1 Hz).' },
  { key: 'yawMinCutoff', label: 'Corte da rotação (repouso)', min: 0.05, max: 10, log: true, format: hz,
    hint: 'Filtro 1€ do yaw em profundidade (5–17). Mais baixo: palma de perfil mais estável.' },
  { key: 'yawBeta', label: 'Resposta da rotação', min: 0, max: 30, step: 0.1, format: (v) => num(v, 1),
    hint: 'Quanto o filtro da rotação abre quando o yaw anda. Alto: acompanha o giro; baixo: o perfil também sai suave.' },
  { key: 'yawDCutoff', label: 'Corte da velocidade (rotação)', min: 0.1, max: 10, log: true, format: hz,
    hint: 'Suavização da velocidade do filtro 1€ da rotação. Quase nunca precisa mudar (1 Hz).' },
  { key: 'radiusMm', label: 'Raio do dedo', min: 3, max: 10, step: 0.5, format: (v) => `${num(v, 1)} mm` },
  { key: 'activationRadiusMm', label: 'Raio do cilindro', min: 0, max: 80, step: 1, format: (v) => `${num(v, 0)} mm`,
    hint: 'Raio da base do cilindro de nós ativos (azul-claro), centrado no dedo. 0 = volume inteiro.' },
  { key: 'activationHeightMm', label: 'Altura do cilindro', min: 0, max: 120, step: 1, format: (v) => `${num(v, 0)} mm`,
    hint: 'Comprimento do cilindro para dentro do tecido, na direção da força. O resto fica congelado (laranja). 0 = volume inteiro.' },
];

/**
 * Gaveta de configurações (fechada por padrão). Divulgação progressiva: em cima só o que
 * alunos e professores usam (importar JSON, cenário, sensibilidade da mão, exibição); a
 * calibração do modelo fica recolhida em "Avançado" (exportar JSON inclusive). Cada
 * controle fora do padrão mostra ↺ para voltar a ele; "Restaurar padrões" volta tudo.
 * Visualização e opções ficam salvas no navegador.
 */
export class Panel {
  readonly stats: HTMLElement;
  private cal: Calibration;
  private ui: UiState;
  private tissueTab: TissueTab = 'kidney';
  private readonly tissueBody: HTMLElement;
  private readonly probeBody: HTMLElement;
  private readonly sensitivityBody: HTMLElement;
  private readonly boundsBody: HTMLElement;
  private readonly clipRange: ClipRange;
  private readonly bladderButtons: HTMLButtonElement[] = [];
  private readonly groupSelects = new Map<string, HTMLSelectElement>();
  private readonly toggleInputs = new Map<ToggleName, HTMLInputElement>();

  constructor(
    root: HTMLElement,
    groups: OrganGroup[],
    cal: Calibration,
    private readonly cb: PanelCallbacks,
    clipRange: ClipRange,
  ) {
    this.clipRange = clipRange;
    this.cal = structuredClone(cal);
    this.cal.bounds = resolveUpdateBox(this.cal.bounds, clipRange.lo, clipRange.hi);
    this.ui = loadUi();
    root.replaceChildren();

    const close = button('×', () => cb.onClose());
    close.className = 'icon-btn small';
    close.setAttribute('aria-label', 'Fechar configurações');
    root.append(el('div', { class: 'drawer-head' }, el('h1', {}, 'Configurações'), close));

    // ---------------------------------------------------------- importar JSON
    const importCaption = el('span', { class: 'file-drop-caption' }, 'Clique ou solte um arquivo JSON');
    const importCard = card(root, 'Importar JSON');
    importCard.append(
      fileDrop(importCaption, (file) => this.importJsonFile(file, importCaption)),
      el('div', { class: 'hint' }, 'Aplica a calibração exportada: tecidos, dedo e região de atualização.'),
    );

    // ---------------------------------------------------------- cenário
    const scenario = card(root, 'Cenário');
    const bladderSeg = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Enchimento da bexiga' });
    for (const p of BLADDER_PRESETS) {
      const b = button(p.label, () => {
        this.cal.bladder.fullness = p.fullness;
        this.cb.onCalibration(this.cal, 'bladder');
        this.refresh();
      });
      this.bladderButtons.push(b);
      bladderSeg.append(b);
    }
    scenario.append(el('div', { class: 'field-label' }, 'Bexiga'), bladderSeg,
      el('div', { class: 'hint' }, 'Bexiga cheia fica maior, mais firme e mais fácil de encontrar.'));

    // ---------------------------------------------------------- mão
    const hand = card(root, 'Mão');
    this.sensitivityBody = el('div');
    hand.append(this.sensitivityBody);

    // ---------------------------------------------------------- exibição
    const display = card(root, 'Exibição');
    const displayToggles: [ToggleName, string][] = [
      ['clinic', 'Consultório ao fundo'],
      ['checker', 'Pele quadriculada (mostra o esticamento)'],
      ['strain', 'Cores de deformação nos órgãos'],
    ];
    for (const [name, label] of displayToggles) display.append(this.toggle(name, label));

    // ---------------------------------------------------------- avançado (recolhido)
    const adv = el('details', { class: 'advanced' }) as HTMLDetailsElement;
    adv.open = this.ui.advancedOpen;
    adv.ontoggle = () => { this.ui.advancedOpen = adv.open; saveUi(this.ui); };
    adv.append(el('summary', {}, 'Avançado', el('span', { class: 'summary-hint' }, 'calibração do modelo')));
    root.append(adv);

    const calSection = section(adv, 'Calibração do tecido', true);
    const tabs = el('div', { class: 'tabs' });
    const tabLabels: Record<TissueTab, string> = { kidney: 'Rins', bladder: 'Bexiga', fill: 'Preenchimento', skin: 'Pele' };
    const tabButtons = (['kidney', 'bladder', 'fill', 'skin'] as const).map((t) => {
      const b = button(tabLabels[t], () => { this.tissueTab = t; tabButtons.forEach((x) => x.classList.toggle('active', x === b)); this.renderTissue(); });
      return b;
    });
    tabButtons[0].classList.add('active');
    tabs.append(...tabButtons);
    this.tissueBody = el('div', { class: 'section-body' });
    calSection.append(tabs, this.tissueBody, el('div', { class: 'buttons' },
      button('Padrão desta aba', () => {
        this.cal[this.tissueTab] = defaultCalibration()[this.tissueTab] as never;
        this.cb.onCalibration(this.cal, this.tissueTab);
        this.refresh();
      }),
      button('Exportar JSON', () => exportCalibration(this.cal)),
    ));

    const probeSection = section(adv, 'Dedo virtual e filtros', false);
    this.probeBody = el('div', { class: 'section-body' });
    probeSection.append(this.probeBody);

    const boundsSection = section(adv, 'Região de atualização', false);
    this.boundsBody = el('div', { class: 'section-body' });
    boundsSection.append(this.boundsBody, el('div', { class: 'buttons' }, button('Volume inteiro', () => {
      this.cal.bounds = fullUpdateBox(this.clipRange.lo, this.clipRange.hi);
      this.cb.onCalibration(this.cal, 'bounds');
      this.refresh();
    })));

    const visSection = section(adv, 'Visibilidade por órgão', false);
    for (const g of groups) {
      const select = el('select') as HTMLSelectElement;
      for (const [value, text] of [['opaco', 'Opaco'], ['translucido', g.id === 'cat' ? 'Raio-X' : 'Translúcido'], ['oculto', 'Oculto']] as const)
        select.append(el('option', { value }, text));
      select.value = g.mode;
      select.onchange = () => {
        this.cb.onViewMode(g.id, select.value as ViewMode);
        this.setViewState('personalizado');
      };
      this.groupSelects.set(g.id, select);
      visSection.append(el('div', { class: 'row' }, el('label', {}, g.label), select));
    }

    const debug = section(adv, 'Desempenho e depuração', false);
    debug.append(
      this.toggle('oit', 'Transparência correta (mais pesada)'),
      this.toggle('nodes', 'Mostrar nós da física'),
      this.toggle('clipPlanes', 'Mostrar planos da região'),
    );
    this.stats = el('div', { class: 'stats' });
    debug.append(this.stats);

    // ---------------------------------------------------------- ações
    root.append(el('div', { class: 'footer-actions' },
      button('Reiniciar deformação', () => this.cb.onResetOrgans()),
      button('Restaurar padrões', () => this.restoreDefaults()),
    ));
    const about = section(root, 'Sobre', false);
    about.append(html(`
      <div class="credit">
        Modelo 3D: <a href="https://sketchfab.com/3d-models/normal-feline-anatomy-digestive-system-ab92a2a9d9024447b0ed4c080ad17106" target="_blank" rel="noopener">Normal Feline Anatomy – Digestive System</a>,
        por Pixelbeaker (CC BY 4.0), simplificado.<br/>
        Gato: <a href="https://sketchfab.com/3d-models/3d-modelling-my-cat-fripouille-0ab14bf98e754f8d90fe1bf1c84ca66c" target="_blank" rel="noopener">3d modelling my cat: Fripouille</a>,
        por guillaume bolis (CC BY 4.0), adaptado.<br/>
        Mão: <a href="https://sketchfab.com/3d-models/human-hand-base-mesh-eaaa6a35c6bb48bda6524de748695be4" target="_blank" rel="noopener">Human Hand Base Mesh</a>, por ferrumiron6 (Sketchfab Standard).<br/>
        Rastreamento da mão: MediaPipe Hand Landmarker (Google, Apache 2.0).<br/>
        Modelo de tecido: Basafa, Sefati &amp; Okamura, “Assessing the Quality of Force Feedback in Soft Tissue Simulation”, IEEE EMBS 2011.
      </div>`));

    // estado salvo: opções e visualização
    for (const [name, input] of this.toggleInputs) cb.onToggle(name, input.checked);
    if (this.ui.view !== 'personalizado') this.applyViewPreset(this.ui.view);
    else cb.onViewPresetChanged('personalizado');
    this.refresh();
  }

  /** Aplica uma predefinição de visualização (barra do topo). */
  applyViewPreset(id: ViewPreset): void {
    for (const [groupId, mode] of Object.entries(VIEW_PRESETS[id].modes)) {
      this.cb.onViewMode(groupId, mode);
      const select = this.groupSelects.get(groupId);
      if (select) select.value = mode;
    }
    this.setViewState(id);
  }

  /** Substitui a calibração exibida (após importar). */
  setCalibration(cal: Calibration): void {
    this.cal = structuredClone(cal);
    this.cal.bounds = resolveUpdateBox(this.cal.bounds, this.clipRange.lo, this.clipRange.hi);
    this.refresh();
  }

  /** Lê um JSON de calibração e aplica em todos os alvos. */
  private async importJsonFile(file: File, caption: HTMLElement): Promise<void> {
    try {
      this.setCalibration(await importCalibration(file));
      (['kidney', 'bladder', 'fill', 'skin', 'probe', 'bounds'] as const).forEach((t) => this.cb.onCalibration(this.cal, t));
      caption.textContent = file.name;
      caption.classList.add('has-file');
    } catch {
      alert('Não foi possível ler o arquivo de calibração.');
    }
  }

  private setViewState(id: ViewPreset | 'personalizado'): void {
    this.ui.view = id;
    saveUi(this.ui);
    this.cb.onViewPresetChanged(id);
  }

  private toggle(name: ToggleName, label: string): HTMLElement {
    const box = checkbox(label, this.ui.toggles[name], (v) => {
      this.ui.toggles[name] = v;
      saveUi(this.ui);
      this.cb.onToggle(name, v);
    });
    this.toggleInputs.set(name, box.querySelector('input')!);
    return box;
  }

  /** Tudo de volta ao padrão: calibração, cenário, sensibilidade, exibição e visualização. */
  private restoreDefaults(): void {
    if (!confirm('Restaurar todas as configurações para o padrão?\n\nCenário, sensibilidade da mão, exibição, visualização e calibração voltam aos valores originais.')) return;
    const def = defaultCalibration();
    def.bounds = fullUpdateBox(this.clipRange.lo, this.clipRange.hi);
    this.cal = def;
    (['kidney', 'bladder', 'fill', 'skin', 'probe', 'bounds'] as const).forEach((t) => this.cb.onCalibration(this.cal, t));
    const ui = defaultUi();
    ui.advancedOpen = this.ui.advancedOpen;
    this.ui = ui;
    for (const [name, input] of this.toggleInputs) {
      input.checked = TOGGLE_DEFAULTS[name];
      this.cb.onToggle(name, input.checked);
    }
    this.applyViewPreset('gato');
    this.cb.onResetOrgans();
    this.refresh();
  }

  /** Redesenha controles e marcações a partir do estado atual. */
  private refresh(): void {
    this.renderTissue();
    this.renderProbe();
    this.renderBounds();
    const probe = this.cal.probe as unknown as Record<string, number>;
    const probeDefaults = defaultCalibration().probe;
    this.sensitivityBody.replaceChildren(
      slider(SENSITIVITY, probe, probeDefaults.gain, () => this.cb.onCalibration(this.cal, 'probe')),
      // ajuste manual da profundidade desliga o reajuste automático a cada Recentrar
      slider(DEPTH, probe, probeDefaults.depthGain, () => this.cb.onCalibration(this.cal, 'probe')),
    );
    this.markBladder();
  }

  private markBladder(): void {
    BLADDER_PRESETS.forEach((p, i) => setPressed(this.bladderButtons[i], Math.abs(this.cal.bladder.fullness - p.fullness) < 0.005));
  }

  private renderTissue(): void {
    const t = this.tissueTab;
    const specs = t === 'bladder' ? [...BLADDER_SLIDERS, ...TISSUE_SLIDERS] : TISSUE_SLIDERS;
    const defaults = defaultCalibration()[t] as unknown as Record<string, number>;
    this.tissueBody.replaceChildren(...specs.map((s) =>
      slider(s, this.cal[t] as unknown as Record<string, number>, defaults[s.key], () => {
        this.cb.onCalibration(this.cal, t);
        if (s.key === 'fullness') this.markBladder();
      })));
  }

  private renderProbe(): void {
    const defaults = defaultCalibration().probe as unknown as Record<string, number>;
    this.probeBody.replaceChildren(...PROBE_SLIDERS.map((s) =>
      slider(s, this.cal.probe as unknown as Record<string, number>, defaults[s.key], () => this.cb.onCalibration(this.cal, 'probe'))));
  }

  private renderBounds(): void {
    const { lo, hi } = updateBoxSliderRange(this.clipRange.lo, this.clipRange.hi);
    const [x0, y0, z0] = lo;
    const [x1, y1, z1] = hi;
    const specs: SliderSpec[] = [
      { key: 'minX', label: 'Mínimo X', min: x0, max: x1, step: 0.0005, format: mm },
      { key: 'maxX', label: 'Máximo X', min: x0, max: x1, step: 0.0005, format: mm },
      { key: 'minY', label: 'Mínimo Y', min: y0, max: y1, step: 0.0005, format: mm },
      { key: 'maxY', label: 'Máximo Y', min: y0, max: y1, step: 0.0005, format: mm },
      { key: 'minZ', label: 'Mínimo Z', min: z0, max: z1, step: 0.0005, format: mm },
      { key: 'maxZ', label: 'Máximo Z', min: z0, max: z1, step: 0.0005, format: mm,
        hint: 'Vértices e nós com posição de repouso fora desta caixa ficam na pose de bind. Na nuvem de nós, esses pontos aparecem em azul-escuro (não somem).' },
    ];
    const box = this.cal.bounds as UpdateBox;
    const full = fullUpdateBox(this.clipRange.lo, this.clipRange.hi) as unknown as Record<string, number>;
    this.boundsBody.replaceChildren(...specs.map((s) =>
      slider(s, box as unknown as Record<string, number>, full[s.key], () => this.cb.onCalibration(this.cal, 'bounds'))));
  }
}

// ------------------------------------------------------------------ helpers DOM

function el(tag: string, attrs: Record<string, string> = {}, ...children: (string | Node)[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

function html(markup: string): Node {
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstChild!;
}

function section(root: HTMLElement, title: string, open: boolean): HTMLElement {
  const details = el('details');
  (details as HTMLDetailsElement).open = open;
  const body = el('div', { class: 'section-body' });
  details.append(el('summary', {}, title), body);
  root.append(details);
  return body;
}

function card(root: HTMLElement, title: string): HTMLElement {
  const body = el('div', { class: 'section-body' });
  root.append(el('section', { class: 'card' }, el('h2', {}, title), body));
  return body;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { type: 'button' }, label) as HTMLButtonElement;
  b.onclick = onClick;
  return b;
}

/** Campo de arquivo: clique abre o seletor; soltar um JSON também importa. */
function fileDrop(caption: HTMLElement, onFile: (file: File) => void): HTMLElement {
  const input = el('input', {
    type: 'file', accept: 'application/json,.json', 'aria-label': 'Arquivo JSON de calibração',
  }) as HTMLInputElement;
  const zone = el('label', { class: 'file-drop' });
  zone.append(input, caption);

  const pick = (file: File | undefined) => { if (file) onFile(file); };
  input.onchange = () => { pick(input.files?.[0]); input.value = ''; };

  const over = (on: boolean) => zone.classList.toggle('dragover', on);
  zone.ondragenter = (e) => { e.preventDefault(); over(true); };
  zone.ondragover = (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    over(true);
  };
  zone.ondragleave = (e) => {
    if (e.relatedTarget instanceof Node && zone.contains(e.relatedTarget)) return;
    over(false);
  };
  zone.ondrop = (e) => {
    e.preventDefault();
    over(false);
    const files = [...(e.dataTransfer?.files ?? [])];
    pick(files.find((f) => /\.json$/i.test(f.name) || f.type === 'application/json') ?? files[0]);
  };
  return zone;
}

function setPressed(b: HTMLButtonElement, on: boolean): void {
  b.classList.toggle('active', on);
  b.setAttribute('aria-pressed', String(on));
}

function checkbox(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const input = el('input', { type: 'checkbox' }) as HTMLInputElement;
  input.checked = checked;
  input.onchange = () => onChange(input.checked);
  const wrap = el('label', { class: 'check' });
  wrap.append(input, label);
  return wrap;
}

const LOG_STEPS = 1000;

/**
 * Controle deslizante ligado a target[spec.key] (escala log quando spec.log). Quando o
 * valor sai do padrão aparece ↺, que o devolve ao padrão.
 */
function slider(spec: SliderSpec, target: Record<string, number>, def: number | undefined, onChange: () => void): HTMLElement {
  const row = el('div', { class: 'row' });
  const value = el('span', { class: 'value' }, spec.format(target[spec.key]));
  const reset = el('button', { type: 'button', class: 'reset', title: def === undefined ? '' : `Voltar ao padrão (${spec.format(def)})` }, '↺') as HTMLButtonElement;
  const input = el('input', { type: 'range', 'aria-label': spec.label }) as HTMLInputElement;
  const lo = spec.log ? Math.log(spec.min) : 0, hi = spec.log ? Math.log(spec.max) : 0;
  const toInput = (v: number) => (spec.log ? String(Math.round(((Math.log(v) - lo) / (hi - lo)) * LOG_STEPS)) : String(v));
  if (spec.log) {
    input.min = '0'; input.max = String(LOG_STEPS); input.step = '1';
    input.oninput = () => { target[spec.key] = Math.exp(lo + (Number(input.value) / LOG_STEPS) * (hi - lo)); update(); };
  } else {
    input.min = String(spec.min); input.max = String(spec.max); input.step = String(spec.step ?? 0.01);
    input.oninput = () => { target[spec.key] = Number(input.value); update(); };
  }
  input.value = toInput(target[spec.key]);
  const isDefault = () => def === undefined || Math.abs(target[spec.key] - def) <= Math.abs(def) * 0.005 + 1e-9;
  const mark = () => { reset.hidden = isDefault(); row.classList.toggle('changed', !isDefault()); };
  reset.onclick = () => {
    if (def === undefined) return;
    target[spec.key] = def;
    input.value = toInput(def);
    update();
  };
  function update() { value.textContent = spec.format(target[spec.key]); mark(); onChange(); }
  mark();
  row.append(el('label', {}, spec.label), el('span', { class: 'value-wrap' }, reset, value), input);
  if (spec.hint) row.append(el('div', { class: 'hint' }, spec.hint));
  return row;
}
