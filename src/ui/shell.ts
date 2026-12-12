import type { HandPhase } from '../app/handTracker';
import { VIEW_PRESETS, type ViewPreset } from './presets';

export interface ShellCallbacks {
  onViewPreset(id: ViewPreset): void;
  /** true se recentrou (havia mão). */
  onRecenter(): boolean;
  onRetryCamera(): void;
}

/**
 * A "moldura" do simulador em volta da cena 3D: barra do topo (o que ver, câmera,
 * configurações, ajuda), situação da mão e Recentrar, primeiros passos, o cartão
 * "Como usar" e a janela da câmera. A gaveta de configurações em si é o Panel.
 */
export class Shell {
  private readonly viewButtons = new Map<ViewPreset, HTMLButtonElement>();
  private readonly chip = byId('hand-chip');
  private readonly chipText = byId('hand-chip-text');
  private readonly recenterBtn = byId<HTMLButtonElement>('btn-recenter');
  private readonly onboarding = byId('onboarding');
  private readonly startBtn = byId<HTMLButtonElement>('btn-start');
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

  constructor(cb: ShellCallbacks) {
    const seg = byId('view-presets');
    for (const id of Object.keys(VIEW_PRESETS) as ViewPreset[]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = VIEW_PRESETS[id].label;
      b.title = VIEW_PRESETS[id].title;
      b.onclick = () => cb.onViewPreset(id);
      this.viewButtons.set(id, b);
      seg.append(b);
    }

    const recenter = () => {
      if (!cb.onRecenter()) { this.flashChip(); return; }
      // na primeira vez (Começar), os primeiros passos dão lugar ao "Como usar"
      if (!this.started) { this.finishOnboarding(); this.setHelpOpen(true); }
    };
    this.recenterBtn.onclick = recenter;
    this.startBtn.onclick = recenter;
    this.retryBtn.onclick = () => cb.onRetryCamera();
    byId('btn-skip').onclick = () => this.finishOnboarding();
    byId('btn-onb-camera').onclick = () => this.setCameraVisible(true);
    this.helpBtn.onclick = () => this.setHelpOpen(this.help.hidden !== false);
    byId('btn-help-close').onclick = () => this.setHelpOpen(false);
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
    for (const [k, b] of this.viewButtons) {
      b.classList.toggle('active', k === id);
      b.setAttribute('aria-pressed', String(k === id));
    }
  }

  /** Situação da câmera e da mão (chamar algumas vezes por segundo). */
  setHand(phase: HandPhase, text: string, detail: string): void {
    this.phase = phase;
    this.chip.dataset.state = phase;
    this.chipText.textContent = text;
    this.recenterBtn.hidden = !this.started;
    this.recenterBtn.disabled = phase !== 'mao';
    // primeiros passos
    const done = { camera: phase === 'sem-mao' || phase === 'mao', hand: phase === 'mao', start: this.started };
    for (const li of this.onboarding.querySelectorAll<HTMLElement>('li[data-step]'))
      li.classList.toggle('done', done[li.dataset.step as keyof typeof done]);
    this.startBtn.disabled = phase !== 'mao';
    const failed = phase === 'erro' || phase === 'bloqueada';
    this.onbError.hidden = !failed;
    this.retryBtn.hidden = !failed;
    if (failed) {
      byId('onboarding-error-text').textContent = phase === 'bloqueada'
        ? 'O navegador bloqueou a câmera. Clique no ícone de câmera na barra de endereço, permita o acesso e tente de novo.'
        : 'Não foi possível iniciar a câmera ou o detector de mãos. Verifique se outra aba ou programa não está usando a câmera e tente de novo.';
      byId('onboarding-error-detail').textContent = detail ? `Detalhe: ${detail}` : '';
    }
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
