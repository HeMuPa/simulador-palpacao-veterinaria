import { describe, expect, it } from 'vitest';
import { springForce, springMaxSlope } from '../src/physics/springForce';

const L0 = 0.0035, K1 = 16000, K2 = 3e9, EPS = 0.25;
const F = (dl: number) => springForce(dl, L0, K1, K2, EPS);

describe('springForce (eq. 1)', () => {
  it('é zero no repouso e ímpar (tração e compressão simétricas)', () => {
    expect(F(0)).toBe(0);
    for (const dl of [1e-4, 5e-4, 2e-3]) expect(F(-dl)).toBeCloseTo(-F(dl), 12);
  });

  it('segue o polinômio K1·Δl + K2·Δl³ (×l0) abaixo da deformação crítica', () => {
    const dl = 0.5 * EPS * L0;
    expect(F(dl)).toBeCloseTo((K1 * dl + K2 * dl ** 3) * L0, 12);
  });

  it('é C¹-contínua na deformação crítica', () => {
    const xc = EPS * L0, e = 1e-9;
    // sem salto: a variação em torno de xc é só a da inclinação (≈ B · 2e)
    expect(Math.abs(F(xc + e) - F(xc - e))).toBeLessThan(2.5 * e * springMaxSlope(L0, K1, K2, EPS));
    const slopeBelow = (F(xc - e) - F(xc - 2 * e)) / e;
    const slopeAbove = (F(xc + 2 * e) - F(xc + e)) / e;
    expect(slopeAbove / slopeBelow).toBeCloseTo(1, 3);
  });

  it('é linear acima da deformação crítica, com inclinação B = springMaxSlope', () => {
    const xc = EPS * L0;
    const slope = (F(3 * xc) - F(2 * xc)) / xc;
    expect(slope / springMaxSlope(L0, K1, K2, EPS)).toBeCloseTo(1, 6);
  });

  it('cresce monotonicamente', () => {
    let prev = -Infinity;
    for (let dl = -3 * EPS * L0; dl <= 3 * EPS * L0; dl += 1e-5) {
      const f = F(dl);
      expect(f).toBeGreaterThan(prev);
      prev = f;
    }
  });
});
