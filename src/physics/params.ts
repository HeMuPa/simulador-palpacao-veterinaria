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

/** A bexiga acrescenta enchimento e incompressibilidade da urina. */
export interface BladderParams extends TissueParams {
  /** Enchimento, 0 (vazia) a 1 (cheia): muda o volume e a pressão interna. */
  fullness: number;
  /** Rigidez volumétrica da urina, em Pa (pressão por variação relativa de volume). */
  pressure: number;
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
};

/** Fração da altura do rim (lado dorsal) presa à parede do corpo. */
export const KIDNEY_ANCHOR_FRACTION = 0.0;
/** Raio em torno do colo da bexiga cujos nós ficam presos (m). */
export const BLADDER_NECK_RADIUS = 0.008;
/** Volume da bexiga vazia e cheia, como fração do volume do modelo 3D. */
export const BLADDER_EMPTY_SCALE = 0.4;
export const BLADDER_FULL_SCALE = 1.2;
/**
 * Multiplicador da rigidez da parede conforme o enchimento: vazia = flácida,
 * cheia = parede esticada e tensa. Rigidez efetiva = K1 · ganho(enchimento).
 */
export function bladderStiffnessGain(fullness: number): number {
  return 0.2 + 2.8 * fullness * fullness;
}
