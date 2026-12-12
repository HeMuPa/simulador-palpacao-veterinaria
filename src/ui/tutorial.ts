import { ILLUSTRATIONS } from './illustrations';

/**
 * Tutorial guiado: um cartão pequeno embaixo da tela ensina uma interação por vez, e cada
 * passo só avança quando a pessoa faz a ação (ou clica em "Pular"). Dá para voltar a
 * qualquer passo, sair a qualquer momento e refazer pelo botão ?.
 *
 * Inspiração: guias de rastreamento de mão da Meta e da Ultraleap (uma interação por vez,
 * aprender fazendo, alvos para alcançar, mostrar o gesto para copiar, avisar quando a mão
 * some, poder refazer o tutorial inteiro ou um trecho) e a recomendação do NN/g de
 * tutoriais curtos e puláveis.
 */

export type StepId = 'mover' | 'recentrar' | 'girar' | 'raiox' | 'rim' | 'fim';

/** O tutorial completo, na ordem. */
export const TUTORIAL_STEPS: readonly StepId[] = ['mover', 'recentrar', 'girar', 'raiox', 'rim', 'fim'];

/** O que o tutorial lê do simulador a cada quadro. */
export interface TutorialInput {
  /** Mão detectada pela câmera. */
  handVisible: boolean;
  /**
   * Deslocamento da ponta do indicador desde o Recentrar, em frações da imagem, já no
   * sentido da tela (dx > 0: dedo para a direita; dy > 0: para cima). Sem a sensibilidade.
   */
  dx: number;
  dy: number;
  /** O dedo toca o gato. */
  contacting: boolean;
  /** Câmera da cena (rad, rad, m). */
  cameraAlpha: number;
  cameraBeta: number;
  cameraRadius: number;
  /** Visualização ativa ('gato', 'raiox' ou 'personalizado'). */
  view: string;
  /** Força suavizada no rim mais apertado (N). */
  kidneyForceN: number;
}

export type TutorialEvent = 'recentrar';

export interface StepFeedback {
  /** 0–1, para a barra de progresso. */
  progress: number;
  done: boolean;
  /** Dica curta sob a barra (opcional). */
  status?: string;
}

/** Alvo na tela para o dedo alcançar, no mesmo referencial de `dx`/`dy`. */
export interface StepTarget {
  dx: number;
  dy: number;
  index: number;
  total: number;
}

export interface Step {
  id: StepId;
  title: string;
  /** HTML curto. */
  text: string;
  /** Mostra o aviso "não estou vendo sua mão" quando ela some. */
  needsHand: boolean;
  /** Seletor CSS de um controle da tela a destacar durante o passo. */
  highlight?: string;
  /** Mensagem de acerto. */
  doneText(): string;
  /** Quanto tempo a mensagem de acerto fica antes do próximo passo (ms). */
  successMs?: number;
  /** Passo final: sem barra, com o botão Concluir. */
  final?: boolean;
  update(input: TutorialInput, dt: number): StepFeedback;
  notify?(e: TutorialEvent): void;
  /** Alvo atual na tela (passo "Mova o dedo"). */
  target?(): StepTarget | null;
}

export interface TutorialHooks {
  /** Posição na tela (px CSS) onde o dedo fica com o deslocamento (dx, dy); null se fora. */
  screenOf?(dx: number, dy: number): { x: number; y: number } | null;
}

// --------------------------------------------------------------------- limiares

/** Alvos do passo "Mova o dedo": esquerda, direita e em cima do ponto de partida. */
export const MOVE_TARGETS: readonly { dx: number; dy: number }[] = [
  { dx: -0.28, dy: 0 },
  { dx: 0.28, dy: 0 },
  { dx: 0, dy: 0.2 },
];
/** Distância (mesma unidade de dx/dy) que conta como "chegou no alvo". */
export const MOVE_HIT = 0.07;
/** Giro da câmera somado (rad; a roda de zoom também conta) para concluir "Gire a vista". */
export const ORBIT_RAD = 1.2;
/** Força no rim que conta como "encontrou" (N) e por quanto tempo (s). */
export const KIDNEY_N = 0.1;
export const KIDNEY_HOLD_S = 0.15;

/** Fábricas dos passos (cada vez que se entra num passo, ele começa do zero). */
export function makeSteps(): Record<StepId, () => Step> {
  return {
    mover: () => {
      let k = 0;
      const total = MOVE_TARGETS.length;
      return {
        id: 'mover',
        title: 'Mova o dedo',
        text: 'A bolinha laranja é o seu dedo: ela segue a ponta do indicador. Mova a mão para levá-la até cada alvo que aparecer.',
        needsHand: true,
        doneText: () => 'Isso! O dedo vai aonde a sua mão vai.',
        target: () => (k < total ? { ...MOVE_TARGETS[k], index: k, total } : null),
        update(i) {
          if (i.handVisible && k < total) {
            const t = MOVE_TARGETS[k];
            if (Math.hypot(i.dx - t.dx, i.dy - t.dy) < MOVE_HIT) k++;
          }
          return { progress: k / total, done: k >= total, status: k < total ? `Alvo ${k + 1} de ${total}` : undefined };
        },
      };
    },

    // O Recentrar é a única calibração: a posição da mão naquele instante vira "o dedo
    // encostado na pele". Daí em diante, aproximar a mão aperta e afastar solta.
    recentrar: () => {
      let done = false;
      return {
        id: 'recentrar',
        title: 'Encoste no gato',
        text: 'Com a mão parada numa posição confortável, aperte <kbd>R</kbd> ou clique em <b>Recentrar mão</b>: o dedo vai encostar na pele do gato, e essa posição da mão passa a ser o “encostado”. Dali, aproxime a mão da câmera para apertar e afaste para soltar.',
        needsHand: true,
        highlight: '#btn-recenter',
        successMs: 2600,
        doneText: () => 'Pronto: a partir daqui, aproximar a mão aperta. Use o R sempre que mudar de posição.',
        update: () => ({ progress: done ? 1 : 0, done }),
        notify(e) { if (e === 'recentrar') done = true; },
      };
    },

    girar: () => {
      let last: [number, number, number] | null = null;
      let total = 0;
      return {
        id: 'girar',
        title: 'Gire a vista',
        text: 'Arraste com o mouse para girar o gato e use a roda do mouse para aproximar ou afastar.',
        needsHand: false,
        doneText: () => 'Isso! Assim você palpa de qualquer ângulo.',
        update(i) {
          if (last)
            total += Math.abs(i.cameraAlpha - last[0]) + Math.abs(i.cameraBeta - last[1])
              + Math.abs(Math.log(Math.max(i.cameraRadius, 1e-6) / Math.max(last[2], 1e-6)));
          last = [i.cameraAlpha, i.cameraBeta, i.cameraRadius];
          const p = Math.min(1, total / ORBIT_RAD);
          return { progress: p, done: p >= 1 };
        },
      };
    },

    raiox: () => ({
      id: 'raiox',
      title: 'Veja por dentro',
      text: 'No topo, clique em <b>Raio-X</b>: a pele fica transparente e os órgãos aparecem.',
      needsHand: false,
      highlight: '#view-presets [data-view="raiox"]',
      doneText: () => 'Agora você vê os órgãos enquanto palpa.',
      update: (i) => ({ progress: i.view === 'raiox' ? 1 : 0, done: i.view === 'raiox' }),
    }),

    rim: () => {
      let hold = 0;
      return {
        id: 'rim',
        title: 'Encontre um rim',
        text: 'Leve o dedo até um rim e aproxime a mão da câmera para apertar até senti-lo. Dica: os rins ficam no alto do abdômen, perto da coluna, logo atrás das costelas.',
        needsHand: true,
        successMs: 2200,
        doneText: () => 'Você encontrou um rim!',
        update(i, dt) {
          hold = i.kidneyForceN >= KIDNEY_N ? hold + dt : 0;
          if (hold >= KIDNEY_HOLD_S) return { progress: 1, done: true };
          return {
            progress: Math.min(0.95, i.kidneyForceN / KIDNEY_N),
            done: false,
            status: i.contacting ? undefined : 'Aproxime a mão da câmera para apertar',
          };
        },
      };
    },

    fim: () => ({
      id: 'fim',
      title: 'Pronto!',
      text: 'Volte para a visão <b>Gato</b> e tente encontrar os rins sem ver por dentro. Na engrenagem você escolhe a bexiga vazia, média ou cheia; o <b>?</b> reabre as instruções.',
      needsHand: false,
      final: true,
      doneText: () => '',
      update: () => ({ progress: 1, done: false }),
    }),
  };
}

// --------------------------------------------------------------------- lembrar quem já fez

const SEEN_KEY = 'palpacao-felina.tutorial.v1';

/** O tutorial já foi concluído ou abandonado neste navegador. */
export function tutorialSeen(): boolean {
  try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; }
}

export function markTutorialSeen(): void {
  try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* sem armazenamento */ }
}

// --------------------------------------------------------------------- cartão

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} não encontrado`);
  return e as T;
}

export class Tutorial {
  private readonly root = byId('coach');
  private readonly illo = byId('coach-illo');
  private readonly count = byId('coach-count');
  private readonly dots = byId('coach-dots');
  private readonly title = byId('coach-title');
  private readonly text = byId('coach-text');
  private readonly bar = byId('coach-bar');
  private readonly fill = byId('coach-fill');
  private readonly status = byId('coach-status');
  private readonly warn = byId('coach-warn');
  private readonly prevBtn = byId<HTMLButtonElement>('coach-prev');
  private readonly skipBtn = byId<HTMLButtonElement>('coach-skip');
  private readonly doneBtn = byId<HTMLButtonElement>('coach-done');
  private readonly exitBtn = byId<HTMLButtonElement>('coach-exit');
  private readonly targetEl = byId('coach-target');
  private readonly targetLabel = byId('coach-target-label');
  private make: Record<StepId, () => Step> | null = null;
  private ids: StepId[] = [];
  private step: Step | null = null;
  private index = -1;
  /** Passos concluídos e pulados (bolinha verde / vazada). */
  private readonly completed = new Set<number>();
  private readonly skipped = new Set<number>();
  private successAt = 0;
  private highlighted: Element[] = [];
  private shownStatus = '';
  private shownProgress = -1;
  private shownTarget = -1;

  constructor(private readonly hooks: TutorialHooks = {}) {
    this.exitBtn.onclick = () => this.finish();
    this.prevBtn.onclick = () => this.go(this.index - 1);
    this.skipBtn.onclick = () => {
      if (!this.completed.has(this.index)) this.skipped.add(this.index);
      this.go(this.index + 1);
    };
    this.doneBtn.onclick = () => this.finish();
  }

  get active(): boolean {
    return this.index >= 0;
  }

  /** Começa do primeiro passo. */
  start(): void {
    this.make = makeSteps();
    this.ids = [...TUTORIAL_STEPS];
    this.completed.clear();
    this.skipped.clear();
    this.root.hidden = false;
    this.go(0);
  }

  notify(e: TutorialEvent): void {
    if (this.step && !this.successAt) this.step.notify?.(e);
  }

  /** Chamar a cada quadro enquanto ativo. */
  update(input: TutorialInput, dt: number): void {
    const step = this.step;
    if (!step) return;
    if (this.successAt) {
      if (performance.now() - this.successAt > (step.successMs ?? 2000)) this.go(this.index + 1);
      return;
    }
    if (step.final) return;
    const handMissing = step.needsHand && !input.handVisible;
    if (this.warn.hidden !== !handMissing) this.warn.hidden = !handMissing;
    const fb = step.update(input, dt);
    this.setProgress(fb.progress);
    this.setStatus(handMissing ? '' : fb.status ?? '');
    this.placeTarget(fb.done ? null : step.target?.() ?? null);
    if (fb.done) this.succeed(step);
  }

  /** Passos de lição (sem o final). */
  private get lessons(): StepId[] {
    return this.ids.filter((id) => id !== 'fim');
  }

  private go(i: number): void {
    if (!this.make) return;
    this.clearHighlight();
    this.placeTarget(null);
    this.successAt = 0;
    if (i >= this.ids.length) { this.finish(); return; }
    this.index = Math.max(0, i);
    const step = this.make[this.ids[this.index]]();
    this.step = step;
    const lessons = this.lessons;
    const n = lessons.indexOf(step.id);
    this.root.classList.remove('success');
    this.root.classList.toggle('final', !!step.final);
    this.illo.innerHTML = ILLUSTRATIONS[step.id];
    this.count.textContent = step.final ? 'Tutorial concluído' : `Passo ${n + 1} de ${lessons.length}`;
    this.renderDots(lessons, step.final ? lessons.length : n);
    this.title.textContent = step.title;
    this.text.innerHTML = step.text;
    this.bar.hidden = !!step.final;
    this.prevBtn.hidden = this.index === 0;
    this.skipBtn.hidden = !!step.final;
    this.doneBtn.hidden = !step.final;
    this.exitBtn.hidden = !!step.final;
    this.warn.hidden = true;
    this.shownProgress = -1;
    this.setProgress(0);
    this.setStatus('');
    if (step.highlight) {
      this.highlighted = [...document.querySelectorAll(step.highlight)];
      for (const e of this.highlighted) e.classList.add('coach-target');
    }
    if (step.final) this.doneBtn.focus();
  }

  /** Bolinhas de progresso, clicáveis para ir direto a um passo. */
  private renderDots(lessons: StepId[], current: number): void {
    this.dots.replaceChildren(...lessons.map((id, k) => {
      const d = document.createElement('button');
      d.type = 'button';
      const idx = this.ids.indexOf(id);
      d.className = k === current ? 'current' : this.completed.has(idx) ? 'done' : this.skipped.has(idx) ? 'skipped' : '';
      d.title = `Passo ${k + 1}`;
      d.setAttribute('aria-label', `Ir para o passo ${k + 1}`);
      d.onclick = () => this.go(idx);
      return d;
    }));
  }

  private succeed(step: Step): void {
    this.successAt = performance.now();
    this.completed.add(this.index);
    this.skipped.delete(this.index);
    this.clearHighlight();
    this.placeTarget(null);
    this.root.classList.add('success');
    this.warn.hidden = true;
    this.setProgress(1);
    this.setStatus(`✓ ${step.doneText()}`);
  }

  private finish(): void {
    this.clearHighlight();
    this.placeTarget(null);
    this.index = -1;
    this.step = null;
    this.ids = [];
    this.successAt = 0;
    this.root.hidden = true;
    markTutorialSeen();
  }

  private clearHighlight(): void {
    for (const e of this.highlighted) e.classList.remove('coach-target');
    this.highlighted = [];
  }

  /** Mostra o alvo do passo na tela, onde o dedo fica quando o alcança. */
  private placeTarget(t: StepTarget | null): void {
    const pos = t && this.hooks.screenOf ? this.hooks.screenOf(t.dx, t.dy) : null;
    if (!t || !pos) {
      if (!this.targetEl.hidden) this.targetEl.hidden = true;
      this.shownTarget = -1;
      return;
    }
    this.targetEl.hidden = false;
    this.targetEl.style.transform = `translate(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px)`;
    if (t.index !== this.shownTarget) {
      this.shownTarget = t.index;
      this.targetLabel.textContent = String(t.index + 1);
      this.targetEl.classList.remove('pop');
      void this.targetEl.offsetWidth; // reinicia a animação de entrada
      this.targetEl.classList.add('pop');
    }
  }

  private setProgress(p: number): void {
    const v = Math.round(Math.max(0, Math.min(1, p)) * 100);
    if (v === this.shownProgress) return;
    this.shownProgress = v;
    this.fill.style.width = `${v}%`;
    this.bar.setAttribute('aria-valuenow', String(v));
  }

  private setStatus(s: string): void {
    if (s === this.shownStatus) return;
    this.shownStatus = s;
    this.status.textContent = s;
  }
}
