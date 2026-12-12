import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  FRAMING_HINT, PALM_MAX, PALM_MIN, framingOf, gaugePosition, isFacing, isGoodDistance, isOpen,
  isUpright, measureHand, type Framing, type HandCheck,
} from '../app/handFraming';
import type { HandPhase } from '../app/handTracker';
import { HandDebugView } from './handDebug';
import { VIEW_PRESETS, type ViewPreset } from './presets';
import { tutorialSeen } from './tutorial';

export interface ShellCallbacks {
  onViewPreset(id: ViewPreset): void;
  /** true se recentrou (havia mão). */
  onRecenter(): boolean;
  onRetryCamera(): void;
  onStartTutorial(): void;
}

/**
 * A "moldura" do simulador em volta da cena 3D: barra do topo (o que ver, câmera,
 * configurações, ajuda), situação da mão e Recentrar, a tela inicial (câmera com guia de
 * enquadramento, Tutorial ou Começar), o cartão "Como usar" e a janela da câmera.
 * A gaveta de configurações é o Panel; o tutorial guiado é o Tutorial.
 */
export class Shell {
  private readonly viewButtons = new Map<ViewPreset, HTMLButtonElement>();
  private readonly chip = byId('hand-chip');
  private readonly chipText = byId('hand-chip-text');
  private readonly recenterBtn = byId<HTMLButtonElement>('btn-recenter');
  private readonly onboarding = byId('onboarding');
  private readonly startBtn = byId<HTMLButtonElement>('btn-start');
  private readonly tutorialBtn = byId<HTMLButtonElement>('btn-tutorial');
  private readonly setupStage = byId('setup-stage');
  private readonly setupVideo = byId<HTMLVideoElement>('setup-video');
  private readonly setupStatus = byId('setup-status');
  private readonly setupStatusText = byId('setup-status-text');
  private readonly setupGauge = byId('setup-gauge');
  private readonly gaugeMark = byId('setup-gauge-mark');
  private shownGauge = -1;
  private readonly setupChecks = byId('setup-checks');
  private shownChecks = '';
  private checksAt = 0;
  /** Inclinação e tamanho da palma suavizados (a medida quadro a quadro oscila). */
  private tiltSmooth: number | null = null;
  private palmSmooth: number | null = null;
  private readonly setupView: HandDebugView;
  private readonly retryBtn = byId<HTMLButtonElement>('btn-retry');
  private readonly onbError = byId('onboarding-error');
  private readonly help = byId('help');
  private readonly helpBtn = byId('btn-help');
  private readonly pip = byId('camera-pip');
  private readonly cameraBtn = byId('btn-camera');
  private readonly settingsBtn = byId('btn-settings');
  private readonly drawer = byId('panel');
  private started = false;
  private phase: HandPhase = 'carregando';
  private framing: Framing | null = null;
  private currentView: ViewPreset | 'personalizado' = 'gato';

  constructor(cb: ShellCallbacks) {
    const seg = byId('view-presets');
    for (const id of Object.keys(VIEW_PRESETS) as ViewPreset[]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = VIEW_PRESETS[id].label;
      b.title = VIEW_PRESETS[id].title;
      b.dataset.view = id;
      b.onclick = () => cb.onViewPreset(id);
      this.viewButtons.set(id, b);
      seg.append(b);
    }

    this.setupView = new HandDebugView(this.setupVideo, byId<HTMLCanvasElement>('setup-overlay'));
    // faixa "distância boa" do medidor
    const lo = gaugePosition(PALM_MIN), hi = gaugePosition(PALM_MAX);
    const zone = byId('setup-gauge-zone');
    zone.style.left = `${lo * 100}%`;
    zone.style.right = `${(1 - hi) * 100}%`;
    byId('setup-gauge-ideal').style.left = `${((lo + hi) / 2) * 100}%`;
    // quem ainda não fez o tutorial vê ele como a opção principal
    const firstVisit = !tutorialSeen();
    this.tutorialBtn.classList.toggle('primary', firstVisit);
    this.startBtn.classList.toggle('primary', !firstVisit);

    /** Recentra; na primeira vez, sai da tela inicial e segue para `next` (ou o "Como usar"). */
    const recenter = (next?: () => void) => {
      if (!cb.onRecenter()) { this.flashChip(); return; }
      if (this.started) return;
      this.finishOnboarding();
      if (next) next();
      else if (!tutorialSeen()) this.setHelpOpen(true);
    };
    this.recenterBtn.onclick = () => recenter();
    this.startBtn.onclick = () => recenter();
    this.tutorialBtn.onclick = () => recenter(() => cb.onStartTutorial());
    this.retryBtn.onclick = () => cb.onRetryCamera();
    byId('btn-skip').onclick = () => this.finishOnboarding();
    this.helpBtn.onclick = () => this.setHelpOpen(this.help.hidden !== false);
    byId('btn-help-close').onclick = () => this.setHelpOpen(false);
    byId('btn-help-tutorial').onclick = () => {
      this.setHelpOpen(false);
      if (!this.started) this.finishOnboarding();
      cb.onStartTutorial();
    };
    this.chip.onclick = () => this.setCameraVisible(!this.cameraVisible);
    this.cameraBtn.onclick = () => this.setCameraVisible(!this.cameraVisible);
    byId('pip-close').onclick = () => this.setCameraVisible(false);
    this.settingsBtn.onclick = () => this.setSettingsOpen(this.drawer.hidden !== false);

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') { this.setSettingsOpen(false); this.setHelpOpen(false); }
      if ((e.key === 'r' || e.key === 'R') && !e.repeat) recenter();
    });
    this.recenterBtn.hidden = true;
  }

  /** A tela inicial (com a prévia da câmera) está aberta. */
  get setupVisible(): boolean {
    return this.onboarding.hidden === false;
  }

  /** Visualização ativa no topo. */
  get view(): ViewPreset | 'personalizado' {
    return this.currentView;
  }

  get cameraVisible(): boolean {
    return this.pip.hidden === false;
  }

  setCameraVisible(on: boolean): void {
    this.pip.hidden = !on;
    this.cameraBtn.setAttribute('aria-pressed', String(on));
  }

  /** Cartão "Como usar". Enquanto aberto, os primeiros passos (se ainda não acabaram) saem da frente. */
  setHelpOpen(open: boolean): void {
    this.help.hidden = !open;
    this.helpBtn.setAttribute('aria-expanded', String(open));
    this.onboarding.hidden = open || this.started;
    if (open) byId('btn-help-close').focus();
  }

  setSettingsOpen(open: boolean): void {
    this.drawer.hidden = !open;
    this.settingsBtn.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('settings-open', open);
  }

  /** Destaca a predefinição ativa (ou nenhuma, se personalizada). */
  setViewPreset(id: ViewPreset | 'personalizado'): void {
    this.currentView = id;
    for (const [k, b] of this.viewButtons) {
      b.classList.toggle('active', k === id);
      b.setAttribute('aria-pressed', String(k === id));
    }
  }

  /**
   * Situação da câmera e da mão (chamar algumas vezes por segundo). `warn` deixa o indicador
   * em amarelo com `text` (ex.: mão inclinada demais).
   */
  setHand(phase: HandPhase, text: string, detail: string, warn = false): void {
    this.phase = phase;
    this.chip.dataset.state = warn ? 'aviso' : phase;
    this.chipText.textContent = text;
    this.recenterBtn.hidden = !this.started;
    this.recenterBtn.disabled = phase !== 'mao';
    // tela inicial
    this.startBtn.disabled = phase !== 'mao';
    this.tutorialBtn.disabled = phase !== 'mao';
    const failed = phase === 'erro' || phase === 'bloqueada';
    this.onbError.hidden = !failed;
    this.retryBtn.hidden = !failed;
    this.setupStage.hidden = failed;
    this.setupStatus.hidden = failed;
    this.setupGauge.hidden = failed;
    this.setupChecks.hidden = failed;
    if (phase === 'carregando') this.showFraming(null, 'Ligando a câmera…');
    if (failed) {
      byId('onboarding-error-text').textContent = phase === 'bloqueada'
        ? 'O navegador bloqueou a câmera. Clique no ícone de câmera na barra de endereço, permita o acesso e tente de novo.'
        : 'Não foi possível iniciar a câmera ou o detector de mãos. Verifique se outra aba ou programa não está usando a câmera e tente de novo.';
      byId('onboarding-error-detail').textContent = detail ? `Detalhe: ${detail}` : '';
    }
  }

  /**
   * Prévia da câmera na tela inicial: espelha o vídeo do rastreador, desenha a mão e diz
   * se ela está bem enquadrada. Chamar a cada quadro enquanto `setupVisible`.
   */
  drawSetup(
    src: HTMLVideoElement,
    landmarks: NormalizedLandmark[] | null,
    world: readonly { x: number; y: number; z: number }[] | null,
  ): void {
    if (this.setupVideo.srcObject !== src.srcObject) {
      this.setupVideo.srcObject = src.srcObject;
      if (src.srcObject) void this.setupVideo.play().catch(() => { /* toca quando puder */ });
    }
    this.setupView.draw(landmarks);
    const check = this.phase === 'mao' ? measureHand(landmarks, src.videoWidth / src.videoHeight, world) : null;
    const ema = (prev: number | null, v: number) => (prev === null ? v : prev + 0.25 * (v - prev));
    if (check?.tiltDeg != null) check.tiltDeg = this.tiltSmooth = ema(this.tiltSmooth, check.tiltDeg);
    else this.tiltSmooth = null;
    if (check) check.palm = this.palmSmooth = ema(this.palmSmooth, check.palm);
    else this.palmSmooth = null;
    // medidor de distância: onde a mão está entre "longe" e "perto"
    const g = check ? Math.round(gaugePosition(check.palm) * 200) / 2 : -1;
    if (g !== this.shownGauge) {
      this.shownGauge = g;
      this.gaugeMark.hidden = g < 0;
      if (check) {
        this.gaugeMark.style.left = `${g}%`;
        this.gaugeMark.classList.toggle('in', check.palm >= PALM_MIN && check.palm <= PALM_MAX);
      }
    }
    const now = performance.now();
    if (now - this.checksAt > 150) {
      this.checksAt = now;
      this.showChecks(check);
    }
    if (this.phase !== 'mao' && this.phase !== 'sem-mao') return;
    const framing = this.phase === 'mao' ? framingOf(check) : 'sem-mao';
    if (framing !== this.framing) this.showFraming(framing, FRAMING_HINT[framing]);
  }

  /** Lista de checagens da tela inicial, com o valor medido de cada uma. */
  private showChecks(c: HandCheck | null): void {
    const rows: [string, boolean | null, string][] = c
      ? [
        ['aberta', isOpen(c), isOpen(c) ? 'aberta' : c.indexOpen ? 'dedos dobrados' : 'indicador dobrado'],
        ['frente', isFacing(c), c.tiltDeg === null ? '—' : `inclinada ${Math.round(c.tiltDeg)}°`],
        ['empe', isUpright(c), `girada ${Math.round(c.rollDeg)}°`],
        ['distancia', isGoodDistance(c), c.palm < PALM_MIN ? 'longe' : c.palm > PALM_MAX ? 'perto' : 'boa'],
      ]
      : ['aberta', 'frente', 'empe', 'distancia'].map((k) => [k, null, '—']);
    const key = rows.map((r) => r.join(':')).join('|');
    if (key === this.shownChecks) return;
    this.shownChecks = key;
    for (const [k, ok, val] of rows) {
      const li = this.setupChecks.querySelector<HTMLElement>(`[data-check="${k}"]`)!;
      if (ok === null) delete li.dataset.ok;
      else li.dataset.ok = ok ? '1' : '0';
      li.querySelector('.val')!.textContent = val;
    }
  }

  private showFraming(framing: Framing | null, text: string): void {
    this.framing = framing;
    const state = framing ?? 'carregando';
    this.setupStage.dataset.framing = state;
    this.setupStatus.dataset.framing = state;
    this.setupStatusText.textContent = text;
  }

  private finishOnboarding(): void {
    this.started = true;
    this.onboarding.hidden = true;
    this.recenterBtn.hidden = false;
    this.recenterBtn.disabled = this.phase !== 'mao';
  }

  private flashChip(): void {
    this.chip.classList.remove('flash');
    void this.chip.offsetWidth; // reinicia a animação
    this.chip.classList.add('flash');
  }
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} não existe no index.html`);
  return el as T;
}
