/**
 * Eq. (1) de Basafa, Sefati & Okamura (2011): mola não linear bifásica.
 *
 * - |Δl/l0| ≤ Δlc: F = (K1·Δl + K2·Δl³)·l0          (trecho não linear, deformações pequenas)
 * - |Δl/l0| > Δlc: F = (A + B·(|Δl| − l0·Δlc))·sgn(Δl) (trecho linear)
 *
 * A e B tornam a curva C¹-contínua. O fator l0 do primeiro trecho está embutido
 * em A e B, de modo que molas menores são mais macias (como no artigo).
 *
 * Unidades SI: Δl e l0 em metros, K1 em N/m², K2 em N/m⁴, força em N.
 */
export function springForce(dl: number, l0: number, k1: number, k2: number, epsC: number): number {
  const x = Math.abs(dl);
  const xc = epsC * l0;
  if (x <= xc) return (k1 * dl + k2 * dl * dl * dl) * l0;
  const a = (k1 * xc + k2 * xc * xc * xc) * l0;
  const b = (k1 + 3 * k2 * xc * xc) * l0;
  return Math.sign(dl) * (a + b * (x - xc));
}

/** Maior inclinação dF/dΔl da mola (a do trecho linear, B). Limita o passo de tempo estável. */
export function springMaxSlope(l0: number, k1: number, k2: number, epsC: number): number {
  const xc = epsC * l0;
  return (k1 + 3 * k2 * xc * xc) * l0;
}
