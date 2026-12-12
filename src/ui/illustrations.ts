/**
 * Ilustrações animadas dos passos do tutorial (SVG com animação SMIL, sem arquivos
 * externos). As cores vêm do CSS (classes .ill-*), então seguem o tema da interface.
 */

/** Mão aberta vista de frente, com o centro da palma na origem; a bolinha é a ponta do indicador. */
const HAND = `
  <g transform="scale(1.2)">
    <g class="ill-hand">
      <rect x="-13" y="-4" width="26" height="24" rx="9"/>
      <rect x="-12" y="-24" width="6" height="24" rx="3"/>
      <rect x="-5" y="-28" width="6" height="27" rx="3"/>
      <rect x="2" y="-25" width="6" height="25" rx="3"/>
      <rect x="9" y="-19" width="5.5" height="20" rx="2.75"/>
      <rect x="-20" y="-3" width="6.5" height="19" rx="3.25" transform="rotate(-30 -16.75 6.5)"/>
    </g>
    <circle class="ill-tip" cx="-9" cy="-22" r="4.2"/>
  </g>`;

const EASE = 'calcMode="spline" keySplines="0.45 0 0.55 1;0.45 0 0.55 1"';

const svg = (body: string) => `<svg class="ill" viewBox="0 0 120 96" aria-hidden="true">${body}</svg>`;

/** Rim de perfil (feijão), centrado na origem. */
const KIDNEY = 'M0 -9 C8 -9 11 -3 10 2 C9 8 3 10 0 8 C-2 7 -1 3 -4 2 C-8 1 -9 -3 -7 -6 C-5 -8 -3 -9 0 -9 Z';

export const ILLUSTRATIONS = {
  // a mão desliza de um lado para o outro
  mover: svg(`
    <path class="ill-faint" d="M16 82 H104" stroke-dasharray="3 4"/>
    <path class="ill-faint" d="M24 76 l-6 6 6 6 M96 76 l6 6 -6 6"/>
    <circle class="ill-target" cx="21" cy="26" r="7"/>
    <circle class="ill-target" cx="77" cy="18" r="7"/>
    <g transform="translate(60 50)"><g>
      <animateTransform attributeName="transform" type="translate" values="-28 2;28 -6;-28 2" dur="2.8s" repeatCount="indefinite" ${EASE}/>
      ${HAND}
    </g></g>`),

  // a tecla R sendo apertada
  recentrar: svg(`
    <circle class="ill-faint" cx="60" cy="48" r="34" stroke-dasharray="4 5">
      <animateTransform attributeName="transform" type="rotate" values="0 60 48;360 60 48" dur="8s" repeatCount="indefinite"/>
    </circle>
    <g>
      <animateTransform attributeName="transform" type="translate" values="0 0;0 0;0 4;0 0;0 0" keyTimes="0;0.45;0.55;0.68;1" dur="2.4s" repeatCount="indefinite"/>
      <rect class="ill-key" x="40" y="28" width="40" height="38" rx="7"/>
      <text class="ill-keytext" x="60" y="54" text-anchor="middle">R</text>
    </g>`),

  // o mouse arrasta e o gato gira na mesa
  girar: svg(`
    <g transform="translate(44 54)"><g>
      <animateTransform attributeName="transform" type="scale" values="1 1;0.35 1;1 1" dur="3s" repeatCount="indefinite" ${EASE}/>
      <ellipse class="ill-soft" rx="28" ry="12"/>
      <circle class="ill-soft" cx="24" cy="-12" r="8"/>
    </g></g>
    <path class="ill-accent" d="M14 30 Q44 14 74 30" marker-end="url(#ill-arrow)"/>
    <defs><marker id="ill-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path class="ill-arrowhead" d="M0 0 L10 5 L0 10 z"/></marker></defs>
    <g transform="translate(98 56)"><g>
      <animateTransform attributeName="transform" type="translate" values="-7 0;7 0;-7 0" dur="3s" repeatCount="indefinite" ${EASE}/>
      <rect class="ill-soft" x="-10" y="-16" width="20" height="30" rx="10"/>
      <path class="ill-button" d="M-10 -4 A10 10 0 0 1 0 -16 V-4 Z"/>
      <path class="ill-line" d="M0 -16 V-4 M-10 -4 H10"/>
    </g></g>`),

  // o seletor passa de Gato para Raio-X
  raiox: svg(`
    <rect class="ill-soft" x="12" y="30" width="96" height="28" rx="8"/>
    <rect class="ill-sel" x="15" y="33" width="44" height="22" rx="6">
      <animate attributeName="x" values="15;15;61;61;15" keyTimes="0;0.4;0.52;0.9;1" dur="3.2s" repeatCount="indefinite"/>
    </rect>
    <text class="ill-text" x="37" y="48" text-anchor="middle">Gato</text>
    <text class="ill-text" x="83" y="48" text-anchor="middle">Raio-X</text>
    <g>
      <animateTransform attributeName="transform" type="translate" values="18 26;0 0;0 0;18 26" keyTimes="0;0.38;0.9;1" dur="3.2s" repeatCount="indefinite"/>
      <path class="ill-cursor" d="M84 50 l0 17 l4.5 -4.2 l3.3 7.4 l3.2 -1.4 l-3.3 -7.3 l6.3 -0.3 z"/>
    </g>`),

  // abdômen com os dois rins perto da coluna e um alvo pulsando
  rim: svg(`
    <ellipse class="ill-soft" cx="60" cy="52" rx="48" ry="30"/>
    <path class="ill-line" d="M16 38 Q60 20 104 38"/>
    <path class="ill-kidney" transform="translate(48 42)" d="${KIDNEY}"/>
    <path class="ill-kidney" transform="translate(74 40) scale(-1 1)" d="${KIDNEY}"/>
    <circle class="ill-target" cx="49" cy="42" r="6">
      <animate attributeName="r" values="5;14;5" dur="1.8s" repeatCount="indefinite"/>
      <animate attributeName="opacity" values="1;0;1" dur="1.8s" repeatCount="indefinite"/>
    </circle>`),

  fim: svg(`
    <circle class="ill-okring" cx="60" cy="48" r="27"/>
    <path class="ill-check" d="M46 49 l10 10 l19 -21" stroke-dasharray="44" stroke-dashoffset="44">
      <animate attributeName="stroke-dashoffset" values="44;0;0" keyTimes="0;0.35;1" dur="2.6s" repeatCount="indefinite"/>
    </path>`),
} as const;
