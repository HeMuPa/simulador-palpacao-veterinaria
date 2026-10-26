/** Parâmetros calibráveis de um tecido (o que os controles deslizantes alteram). */
export interface TissueParams {
  /** K1 do artigo, em Pa. É a "rigidez": escala toda a curva força × deformação. */
  k1: number;
  /**
   * Não linearidade (adimensional): quanto o termo cúbico pesa em relação ao linear
   * na deformação crítica. K2 = beta · K1 / (Δlc · h)², com h o espaçamento da grade.
   */
  beta: number;
  /** Deformação crítica Δlc: a partir dela a mola passa a ser linear. */
  epsC: number;
  /** Razão de amortecimento (0–1). Alto = acomoda rápido, sem oscilar. */
  damping: number;
  /** Fixação, em Pa: molas fracas que puxam cada nó para a posição de repouso. */
  support: number;
}

/** A bexiga acrescenta enchimento, força da urina e o corte da uretra. */
export interface BladderParams extends TissueParams {
  /** Enchimento, 0 a 1: fração da força máxima da urina. Também escala a rigidez volumétrica (× fullness^1.5). */
  fullness: number;
  /** Rigidez volumétrica da urina, em Pa (pressão por variação relativa de volume). */
  pressure: number;
  /** Força máxima da urina, em N. A força instantânea é fullness × este valor. */
  maxUrineForce: number;
  /** Corte da uretra no Y de repouso (m). Acima disto, sem força da urina nem pressão volumétrica. */
  urethraY: number;
}

export function k2From(p: TissueParams, h: number): number {
  const xc = p.epsC * h;
  return (p.beta * p.k1) / (xc * xc);
}

// Valores iniciais ajustados para que um dedo de 6 mm afundando 8 mm no rim
// produza ~1,5 N: na faixa da curva de rim do artigo (≈0,25 N a 8 mm com sonda de
// 1,9 mm), corrigida pela área de contato maior do dedo. Ver tests/calibration.test.ts.
export const DEFAULT_KIDNEY: TissueParams = {
  k1: 5000,
  beta: 2,
  epsC: 0.25,
  damping: 0.1,
  support: 200,
};

export const DEFAULT_BLADDER: BladderParams = {
  k1: 3000,
  beta: 2,
  epsC: 0.25,
  damping: 0.1,
  support: 3000,
  fullness: 0.7,
  pressure: 60000,
  maxUrineForce: 2,
  urethraY: 0.008,
};

/** Preenchimento grosso do abdômen: mais macio, segura o volume no lugar. */
export const DEFAULT_FILL: TissueParams = {
  k1: 1500,
  beta: 2,
  epsC: 0.25,
  damping: 0.1,
  support: 400,
};

/** Casca da pele: rigidez na faixa do rim, para o dedo não "atravessar" cubos de 4 mm. */
export const DEFAULT_SKIN: TissueParams = {
  k1: 3500,
  beta: 2,
  epsC: 0.25,
  damping: 0.1,
  support: 250,
};

export interface AbdomenMaterials {
  kidney: TissueParams;
  bladder: BladderParams;
  fill: TissueParams;
  skin: TissueParams;
}

/** Fração da altura do rim (lado dorsal) presa à parede do corpo. */
export const KIDNEY_ANCHOR_FRACTION = 0.0;
/** Raio em torno do colo da bexiga cujos nós ficam presos (m). */
export const BLADDER_NECK_RADIUS = 0.008;
