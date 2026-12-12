import { describe, expect, it } from 'vitest';
import { defaultCalibration, sanitize } from '../src/app/calibration';
import { OneEuroAngle, OneEuroFilter } from '../src/app/oneEuro';

const DT = 1 / 30;

function run(filter: OneEuroFilter, xs: number[], minCutoff: number, beta: number, dCutoff = 1): number[] {
  return xs.map((x, i) => filter.filter(x, i * DT, minCutoff, beta, dCutoff));
}

function runAngle(filter: OneEuroAngle, xs: number[], minCutoff: number, beta: number, dCutoff = 1): number[] {
  return xs.map((x, i) => filter.filter(x, i * DT, minCutoff, beta, dCutoff));
}

describe('OneEuroFilter', () => {
  it('o primeiro valor sai intacto e um sinal constante permanece constante', () => {
    const f = new OneEuroFilter();
    expect(f.filter(0.4, 0, 1, 0, 1)).toBe(0.4);
    for (let i = 1; i < 40; i++) expect(f.filter(0.4, i * DT, 1, 0, 1)).toBeCloseTo(0.4, 12);
  });

  it('reset volta a emitir o próximo valor sem interpolar do passado', () => {
    const f = new OneEuroFilter();
    f.filter(0, 0, 1, 0, 1);
    f.filter(0, DT, 1, 0, 1);
    f.reset();
    expect(f.filter(1, 1, 1, 0, 1)).toBe(1);
  });

  it('com beta 0 e corte baixo, reduz a amplitude de um ruído em torno de um ponto', () => {
    const raw: number[] = [];
    for (let i = 0; i < 90; i++) raw.push(0.5 + ((i % 2) * 2 - 1) * 0.02);
    const out = run(new OneEuroFilter(), raw, 0.5, 0);
    const amp = (xs: number[]) => {
      const tail = xs.slice(30);
      return Math.max(...tail) - Math.min(...tail);
    };
    expect(amp(out)).toBeLessThan(amp(raw) * 0.5);
  });

  it('beta alto reduz o atraso numa rampa em relação ao mesmo corte com beta 0', () => {
    const ramp = Array.from({ length: 60 }, (_, i) => i * DT);
    const slow = run(new OneEuroFilter(), ramp, 1, 0);
    const fast = run(new OneEuroFilter(), ramp, 1, 20);
    const lag = (ys: number[]) => ramp[59]! - ys[59]!;
    expect(lag(fast)).toBeGreaterThan(0);
    expect(lag(fast)).toBeLessThan(lag(slow));
  });
});

describe('OneEuroAngle', () => {
  it('o primeiro valor sai intacto e um sinal constante permanece constante', () => {
    const f = new OneEuroAngle();
    expect(f.filter(0.4, 0, 1, 0, 1)).toBeCloseTo(0.4, 12);
    for (let i = 1; i < 40; i++) expect(f.filter(0.4, i * DT, 1, 0, 1)).toBeCloseTo(0.4, 12);
  });

  it('reset volta a emitir o próximo valor sem interpolar do passado', () => {
    const f = new OneEuroAngle();
    f.filter(0, 0, 1, 0, 1);
    f.filter(0, DT, 1, 0, 1);
    f.reset();
    expect(f.filter(1, 1, 1, 0, 1)).toBe(1);
  });

  it('com beta 0 e corte baixo, reduz a amplitude de um ruído em torno de um ponto', () => {
    const raw: number[] = [];
    for (let i = 0; i < 90; i++) raw.push(((i % 2) * 2 - 1) * 0.02);
    const out = runAngle(new OneEuroAngle(), raw, 0.5, 0);
    const amp = (xs: number[]) => {
      const tail = xs.slice(30);
      return Math.max(...tail) - Math.min(...tail);
    };
    expect(amp(out)).toBeLessThan(amp(raw) * 0.5);
  });

  it('um salto ±π → ∓π não atravessa 0; o 1€ escalar no mesmo sinal atravessa', () => {
    const hi = Math.PI - 0.05;
    const lo = -Math.PI + 0.05;
    const raw = [...Array.from({ length: 20 }, () => hi), ...Array.from({ length: 20 }, () => lo)];
    const naive = run(new OneEuroFilter(), raw, 0.5, 0);
    const angled = runAngle(new OneEuroAngle(), raw, 0.5, 0);
    const after = (xs: number[]) => xs.slice(20);
    expect(after(naive).some((y) => Math.abs(y) < 1)).toBe(true);
    expect(after(angled).every((y) => Math.abs(y) > 2)).toBe(true);
  });
});

describe('calibração do filtro 1€', () => {
  it('JSON antigo sem os campos ganha os padrões', () => {
    const cal = sanitize({ version: 1, probe: { gain: 2, radiusMm: 7 } });
    expect(cal.probe.gain).toBe(2);
    expect(cal.probe.radiusMm).toBe(7);
    expect(cal.probe.minCutoff).toBe(defaultCalibration().probe.minCutoff);
    expect(cal.probe.beta).toBe(defaultCalibration().probe.beta);
    expect(cal.probe.dCutoff).toBe(defaultCalibration().probe.dCutoff);
    expect(cal.probe.handMinCutoff).toBe(defaultCalibration().probe.handMinCutoff);
    expect(cal.probe.handBeta).toBe(defaultCalibration().probe.handBeta);
    expect(cal.probe.handDCutoff).toBe(defaultCalibration().probe.handDCutoff);
    expect(cal.probe.yawMinCutoff).toBe(defaultCalibration().probe.yawMinCutoff);
    expect(cal.probe.yawBeta).toBe(defaultCalibration().probe.yawBeta);
    expect(cal.probe.yawDCutoff).toBe(defaultCalibration().probe.yawDCutoff);
  });

  it('luva tem filtro 1€ mais forte que o dedo nos padrões', () => {
    const p = defaultCalibration().probe;
    expect(p.handMinCutoff).toBeLessThan(p.minCutoff);
    expect(p.handBeta).toBeLessThan(p.beta);
  });

  it('dedo, luva e rotação são trios 1€ distintos', () => {
    const p = defaultCalibration().probe;
    expect(p.yawMinCutoff).not.toBe(p.minCutoff);
    expect(p.yawMinCutoff).not.toBe(p.handMinCutoff);
    expect(p.yawBeta).not.toBe(p.beta);
    expect(p.yawBeta).not.toBe(p.handBeta);
  });
});
