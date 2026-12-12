import type { OrganGroup, ViewMode } from '../app/organs';
import {
  defaultCalibration, exportCalibration, fullUpdateBox, importCalibration, resolveUpdateBox,
  type Calibration, type UpdateBox,
} from '../app/calibration';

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
  onToggle(name: 'oit' | 'strain' | 'nodes' | 'clipPlanes' | 'fur', value: boolean): void;
  onCalibration(cal: Calibration, changed: Target): void;
  onResetOrgans(): void;
  onRecenter(): void;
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

const PROBE_SLIDERS: SliderSpec[] = [
  { key: 'gain', label: 'Sensibilidade', min: 0.25, max: 4, step: 0.05, format: (v) => `× ${num(v, 2)}`,
    hint: 'Quanto o dedo virtual anda quando você move o dedo real.' },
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
  { key: 'maxDepthMm', label: 'Profundidade máxima', min: 2, max: 15, step: 0.5, format: (v) => `${num(v, 1)} mm`,
    hint: 'Escala do eixo X do gráfico força × profundidade.' },
  { key: 'activationRadiusMm', label: 'Raio do cilindro', min: 0, max: 80, step: 1, format: (v) => `${num(v, 0)} mm`,
    hint: 'Raio da base do cilindro de nós ativos (azul-claro), centrado no dedo. 0 = volume inteiro.' },
  { key: 'activationHeightMm', label: 'Altura do cilindro', min: 0, max: 120, step: 1, format: (v) => `${num(v, 0)} mm`,
    hint: 'Comprimento do cilindro para dentro do tecido, na direção da força. O resto fica congelado (laranja). 0 = volume inteiro.' },
];

export class Panel {
  readonly graph: HTMLCanvasElement;
  readonly stats: HTMLElement;
  private cal: Calibration;
  private tissueTab: TissueTab = 'kidney';
  private readonly tissueBody: HTMLElement;
  private readonly probeBody: HTMLElement;
  private readonly handStatus: HTMLElement;
  private readonly boundsBody: HTMLElement;
  private readonly clipRange: ClipRange;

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
    root.innerHTML = `
      <h1>Palpação felina</h1>
      <div class="subtitle">Volume único · pele, preenchimento e órgãos · massa-mola (Basafa et al., 2011)</div>
    `;

    // Força × profundidade
    const graphSection = section(root, 'Força × profundidade', true);
    this.graph = el('canvas', { id: 'graph' }) as HTMLCanvasElement;
    graphSection.append(this.graph, html('<div class="legend"><span class="now">palpação atual</span><span class="prev">anterior</span></div>'));

    // Calibração
    const calSection = section(root, 'Calibração do tecido', true);
    const tabs = el('div', { class: 'tabs' });
    const tabLabels: Record<TissueTab, string> = {
      kidney: 'Rins', bladder: 'Bexiga', fill: 'Preenchimento', skin: 'Pele',
    };
    const tabButtons = (['kidney', 'bladder', 'fill', 'skin'] as const).map((t) => {
      const b = el('button', {}, tabLabels[t]) as HTMLButtonElement;
      b.onclick = () => { this.tissueTab = t; tabButtons.forEach((x) => x.classList.toggle('active', x === b)); this.renderTissue(); };
      return b;
    });
    tabButtons[0].classList.add('active');
    tabs.append(...tabButtons);
    this.tissueBody = el('div', { class: 'section-body' });
    const fileInput = el('input', { type: 'file', accept: 'application/json', style: 'display:none' }) as HTMLInputElement;
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        this.setCalibration(await importCalibration(file));
        (['kidney', 'bladder', 'fill', 'skin', 'probe', 'bounds'] as const).forEach((t) => this.cb.onCalibration(this.cal, t));
      } catch {
        alert('Não foi possível ler o arquivo de calibração.');
      }
      fileInput.value = '';
    };
    const buttons = el('div', { class: 'buttons' });
    buttons.append(
      button('Restaurar padrão', () => {
        const def = defaultCalibration();
        this.cal[this.tissueTab] = def[this.tissueTab] as never;
        this.renderTissue();
        this.cb.onCalibration(this.cal, this.tissueTab);
      }),
      button('Exportar JSON', () => exportCalibration(this.cal)),
      button('Importar JSON', () => fileInput.click()),
      fileInput,
    );
    calSection.append(tabs, this.tissueBody, buttons);

    // Dedo
    const probeSection = section(root, 'Dedo virtual', true);
    this.handStatus = el('div', { class: 'hint' }, 'Ligando câmera…');
    this.probeBody = el('div', { class: 'section-body' });
    probeSection.append(
      this.handStatus,
      el('div', { class: 'hint' },
        'A palma gira em profundidade pelo vão 5–17 (Recentrar = de costas para a câmera da clínica); os dedos vêm do MediaPipe. '
        + 'A ponta do indicador segue o mapeamento 2D (tamanho da palma para a profundidade). Recentrar põe essa ponta à frente da pele.'),
      this.probeBody,
      el('div', { class: 'buttons' }, button('Recentrar', () => this.cb.onRecenter())),
    );

    // Caixa de atualização do mesh (6 planos)
    const boundsSection = section(root, 'Região de atualização', false);
    this.boundsBody = el('div', { class: 'section-body' });
    const boundsButtons = el('div', { class: 'buttons' });
    boundsButtons.append(button('Volume inteiro', () => {
      this.cal.bounds = fullUpdateBox(this.clipRange.lo, this.clipRange.hi);
      this.renderBounds();
      this.cb.onCalibration(this.cal, 'bounds');
    }));
    boundsSection.append(this.boundsBody, boundsButtons);

    // Visualização
    const viewSection = section(root, 'Visualização', false);
    for (const g of groups) {
      const row = el('div', { class: 'row' });
      const select = el('select') as HTMLSelectElement;
      for (const [value, text] of [['opaco', 'Opaco'], ['translucido', 'Translúcido'], ['oculto', 'Oculto']] as const) {
        const opt = el('option', { value }, text) as HTMLOptionElement;
        if (g.mode === value) opt.selected = true;
        select.append(opt);
      }
      select.onchange = () => this.cb.onViewMode(g.id, select.value as ViewMode);
      row.append(el('label', {}, g.label), select);
      viewSection.append(row);
    }
    viewSection.append(
      checkbox('Textura da pelagem', false, (v) => this.cb.onToggle('fur', v)),
      checkbox('Mapa de deformação', true, (v) => this.cb.onToggle('strain', v)),
      checkbox('Transparência correta (mais pesada)', true, (v) => this.cb.onToggle('oit', v)),
      checkbox('Mostrar nós da física', false, (v) => this.cb.onToggle('nodes', v)),
      checkbox('Mostrar planos da região', false, (v) => this.cb.onToggle('clipPlanes', v)),
      el('div', { class: 'buttons' }, button('Reiniciar deformação', () => this.cb.onResetOrgans())),
    );

    this.stats = el('div', { class: 'stats' });
    root.append(this.stats, html(`
      <div class="credit">
        Modelo 3D: <a href="https://sketchfab.com/3d-models/normal-feline-anatomy-digestive-system-ab92a2a9d9024447b0ed4c080ad17106" target="_blank" rel="noopener">Normal Feline Anatomy – Digestive System</a>,
        por Pixelbeaker (CC BY 4.0), simplificado.<br/>
        Mão: <a href="https://sketchfab.com/3d-models/human-hand-base-mesh-eaaa6a35c6bb48bda6524de748695be4" target="_blank" rel="noopener">Human Hand Base Mesh</a>, por ferrumiron6 (Sketchfab Standard).<br/>
        Modelo de tecido: Basafa, Sefati &amp; Okamura, “Assessing the Quality of Force Feedback in Soft Tissue Simulation”, IEEE EMBS 2011.
      </div>`));

    this.renderTissue();
    this.renderProbe();
    this.renderBounds();
  }

  setHandStatus(text: string): void {
    this.handStatus.textContent = text;
  }

  /** Substitui a calibração exibida (após importar). */
  setCalibration(cal: Calibration): void {
    this.cal = structuredClone(cal);
    this.cal.bounds = resolveUpdateBox(this.cal.bounds, this.clipRange.lo, this.clipRange.hi);
    this.renderTissue();
    this.renderProbe();
    this.renderBounds();
  }

  private renderTissue(): void {
    const t = this.tissueTab;
    const specs = t === 'bladder' ? [...BLADDER_SLIDERS, ...TISSUE_SLIDERS] : TISSUE_SLIDERS;
    this.tissueBody.replaceChildren(...specs.map((s) => slider(s, this.cal[t] as unknown as Record<string, number>, () => this.cb.onCalibration(this.cal, t))));
  }

  private renderProbe(): void {
    this.probeBody.replaceChildren(...PROBE_SLIDERS.map((s) => slider(s, this.cal.probe as unknown as Record<string, number>, () => this.cb.onCalibration(this.cal, 'probe'))));
  }

  private renderBounds(): void {
    const [x0, y0, z0] = this.clipRange.lo;
    const [x1, y1, z1] = this.clipRange.hi;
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
    this.boundsBody.replaceChildren(...specs.map((s) => slider(s, box as unknown as Record<string, number>, () => this.cb.onCalibration(this.cal, 'bounds'))));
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

function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { type: 'button' }, label) as HTMLButtonElement;
  b.onclick = onClick;
  return b;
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

/** Controle deslizante ligado a target[spec.key] (escala log quando spec.log). */
function slider(spec: SliderSpec, target: Record<string, number>, onChange: () => void): HTMLElement {
  const row = el('div', { class: 'row' });
  const value = el('span', { class: 'value' }, spec.format(target[spec.key]));
  const input = el('input', { type: 'range' }) as HTMLInputElement;
  if (spec.log) {
    const lo = Math.log(spec.min), hi = Math.log(spec.max);
    input.min = '0'; input.max = String(LOG_STEPS); input.step = '1';
    input.value = String(Math.round(((Math.log(target[spec.key]) - lo) / (hi - lo)) * LOG_STEPS));
    input.oninput = () => { target[spec.key] = Math.exp(lo + (Number(input.value) / LOG_STEPS) * (hi - lo)); update(); };
  } else {
    input.min = String(spec.min); input.max = String(spec.max); input.step = String(spec.step ?? 0.01);
    input.value = String(target[spec.key]);
    input.oninput = () => { target[spec.key] = Number(input.value); update(); };
  }
  function update() { value.textContent = spec.format(target[spec.key]); onChange(); }
  row.append(el('label', {}, spec.label), value, input);
  if (spec.hint) row.append(el('div', { class: 'hint' }, spec.hint));
  return row;
}
