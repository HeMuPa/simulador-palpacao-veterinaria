import { describe, expect, it } from 'vitest';
import {
  chiralityScore, inPlaneYaw, outOfPlaneYaw, palmFrame, pinTip, placeHandViewLocked,
  signedKnucklePx, TIP, type P3,
} from '../src/app/handPlace';

/** Mão sintética: palma em z = 0, dedos para −y, leve curvatura para −z. */
const HAND: P3[] = Array.from({ length: 21 }, (_, i) => {
  const finger = i === 0 ? -1 : Math.floor((i - 1) / 4);
  const joint = i === 0 ? 0 : (i - 1) % 4;
  const x = finger < 0 ? 0 : (finger - 2) * 0.02;
  const y = finger < 0 ? 0.05 : 0.01 - joint * 0.025;
  const z = finger < 0 ? 0 : -joint * 0.006;
  return { x, y, z };
});

const VIEW = { R: { x: 1, y: 0, z: 0 }, U: { x: 0, y: 1, z: 0 }, F: { x: 0, y: 0, z: 1 } };
const TIP_AT: P3 = { x: 0.1, y: 0.2, z: 0.3 };
const SCALE = 0.7;
const UP: { x: number; y: number }[] = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 }));
UP[0] = { x: 0.5, y: 0.65 };
UP[9] = { x: 0.5, y: 0.35 };

const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: P3, b: P3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: P3, b: P3): P3 => ({
  x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x,
});
const len = (a: P3) => Math.hypot(a.x, a.y, a.z);
const unit = (a: P3) => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };

function rot(p: P3, axis: P3, ang: number): P3 {
  const c = Math.cos(ang), s = Math.sin(ang), d = dot(p, axis);
  const cr = cross(axis, p);
  return {
    x: p.x * c + cr.x * s + axis.x * d * (1 - c),
    y: p.y * c + cr.y * s + axis.y * d * (1 - c),
    z: p.z * c + cr.z * s + axis.z * d * (1 - c),
  };
}

function place(
  shape: P3[],
  image: { x: number; y: number }[] | null = UP,
  side: 'right' | 'left' = 'right',
  yRot = 0,
): P3[] {
  const out: P3[] = [];
  placeHandViewLocked(shape, image, TIP_AT, VIEW, SCALE, side, out, yRot);
  return out;
}

/** Normal da palma no resultado (x × y do referencial de palmFrame). */
const outPalmZ = (p: P3[]) => palmFrame(p)!.z;

describe('palmFrame / chiralityScore', () => {
  it('mão sintética: y da palma ao longo dos dedos; girar não muda a lateralidade', () => {
    const f = palmFrame(HAND)!;
    expect(f.z.z).toBeLessThan(-0.9);
    expect(dot(f.y, { x: 0, y: -1, z: 0 })).toBeGreaterThan(0.9);
    const pitched = HAND.map((p) => rot(p, f.x, 0.7));
    expect(chiralityScore(pitched)).toBeCloseTo(chiralityScore(HAND), 6);
  });
});

describe('inPlaneYaw', () => {
  it('dedos para cima na imagem → 0; para a direita na imagem → yaw negativo (selfie)', () => {
    expect(inPlaneYaw(UP)).toBeCloseTo(0, 6);
    const right = UP.map((p) => ({ ...p }));
    right[0] = { x: 0.4, y: 0.5 };
    right[9] = { x: 0.7, y: 0.5 };
    expect(inPlaneYaw(right)).toBeCloseTo(-Math.PI / 2, 6);
  });
});

const KN: { x: number; y: number }[] = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 }));
KN[0] = { x: 0.5, y: 0.65 };
KN[9] = { x: 0.5, y: 0.35 };
KN[5] = { x: 0.6, y: 0.4 };
KN[17] = { x: 0.4, y: 0.4 };

describe('signedKnucklePx', () => {
  it('dorso para a câmera, mão direita, dedos para cima → 5–17 positivo', () => {
    expect(signedKnucklePx(KN, 1000, 1000)).toBeCloseTo(200, 6);
  });

  it('palma para a câmera (5 e 17 trocados) → negativo', () => {
    const palm = KN.map((p) => ({ ...p }));
    palm[5] = KN[17];
    palm[17] = KN[5];
    expect(signedKnucklePx(palm, 1000, 1000)).toBeCloseTo(-200, 6);
  });
});

describe('outOfPlaneYaw', () => {
  it('de frente, igual ao Recentrar → 0', () => {
    expect(outOfPlaneYaw(80, 80, 1, 1, 1)).toBeCloseTo(0, 6);
    expect(outOfPlaneYaw(-80, -80, 1, 1, 1)).toBeCloseTo(0, 6);
  });

  it('5–17 invertido, ρ ≈ 1 → palma para a câmera (±π)', () => {
    expect(Math.abs(outOfPlaneYaw(-80, 80, 1, 1, 1))).toBeCloseTo(Math.PI, 6);
    expect(Math.abs(outOfPlaneYaw(80, -80, 1, 1, 1))).toBeCloseTo(Math.PI, 6);
  });

  it('5–17 encurtado: 0–5 maior → −π/2; 0–17 maior → +π/2', () => {
    expect(outOfPlaneYaw(0, 80, 1, 1.1, 0.9)).toBeCloseTo(-Math.PI / 2, 6);
    expect(outOfPlaneYaw(0, 80, 1, 0.9, 1.1)).toBeCloseTo(Math.PI / 2, 6);
  });

  it('de perfil com 0–5 ≈ 0–17 reusa o sinal anterior', () => {
    expect(outOfPlaneYaw(0, 80, 1, 1, 1, -1)).toBeCloseTo(-Math.PI / 2, 6);
    expect(outOfPlaneYaw(0, 80, 1, 1, 1, 1)).toBeCloseTo(Math.PI / 2, 6);
  });

  it('palma de frente com ρ inflado e raios empatados → 0, não ±asin', () => {
    expect(outOfPlaneYaw(80, 80, 1.03, 1.01, 1.01, 1)).toBeCloseTo(0, 6);
    expect(outOfPlaneYaw(80, 80, 1.03, 1.01, 1.01, -1)).toBeCloseTo(0, 6);
  });

  it('palma para a câmera com ρ inflado → ±π, sem escolher um sin', () => {
    expect(Math.abs(outOfPlaneYaw(-80, 80, 1.03, 1.01, 0.99))).toBeCloseTo(Math.PI, 6);
  });

  it('inclinação clara com 0–5 ≠ 0–17 não colapsa para 0', () => {
    const yaw = outOfPlaneYaw(56, 80, 1, 1.12, 0.88);
    expect(Math.abs(yaw)).toBeGreaterThan(0.5);
    expect(Math.abs(yaw)).toBeLessThan(Math.PI / 2);
  });

  it('raios quase iguais fora de perfil reusam o sinal, sem inverter', () => {
    const a = outOfPlaneYaw(40, 80, 1, 1.01, 1.00, 1);
    const b = outOfPlaneYaw(40, 80, 1, 1.00, 1.01, 1);
    expect(Math.sign(a)).toBe(Math.sign(b));
    expect(a).toBeCloseTo(b, 6);
  });
});

describe('placeHandViewLocked', () => {
  it('a ponta do indicador cai no alvo e a palma aponta para F', () => {
    const out = place(HAND);
    expect(out[TIP].x).toBeCloseTo(TIP_AT.x, 9);
    expect(out[TIP].y).toBeCloseTo(TIP_AT.y, 9);
    expect(out[TIP].z).toBeCloseTo(TIP_AT.z, 9);
    expect(dot(outPalmZ(out), VIEW.F)).toBeGreaterThan(0.99);
  });

  it('girar a palma 90° em profundidade não muda o enfrentamento na clínica', () => {
    const src = palmFrame(HAND)!;
    const pitched = HAND.map((p) => rot(p, src.x, Math.PI / 2));
    expect(Math.abs(dot(palmFrame(pitched)!.z, src.z))).toBeLessThan(0.2);
    const a = place(HAND), b = place(pitched);
    expect(dot(outPalmZ(a), VIEW.F)).toBeGreaterThan(0.99);
    expect(dot(outPalmZ(b), VIEW.F)).toBeGreaterThan(0.99);
    expect(dot(unit(sub(a[9], a[0])), VIEW.U)).toBeGreaterThan(0.99);
    expect(dot(unit(sub(b[9], b[0])), VIEW.U)).toBeGreaterThan(0.99);
  });

  it('dobrar o indicador na palma de origem ainda dobra no resultado', () => {
    const src = palmFrame(HAND)!;
    const curled = HAND.map((p, i) => {
      if (![6, 7, 8].includes(i)) return p;
      const r = rot(sub(p, HAND[5]), src.x, 1.0);
      return { x: r.x + HAND[5].x, y: r.y + HAND[5].y, z: r.z + HAND[5].z };
    });
    const mcpFlex = (p: P3[]) => {
      const along = unit(sub(p[6], p[5]));
      const palmY = unit(sub(p[9], p[0]));
      return Math.acos(Math.max(-1, Math.min(1, dot(along, palmY))));
    };
    expect(mcpFlex(place(curled))).toBeGreaterThan(mcpFlex(place(HAND)) + 0.4);
  });

  it('yaw no plano da imagem gira a luva em torno de F', () => {
    const sideImg = UP.map((p) => ({ ...p }));
    sideImg[0] = { x: 0.4, y: 0.5 };
    sideImg[9] = { x: 0.7, y: 0.5 };
    const out = place(HAND, sideImg);
    // selfie: direita na imagem → esquerda na tela (−R)
    expect(dot(unit(sub(out[9], out[0])), { x: -1, y: 0, z: 0 })).toBeGreaterThan(0.99);
    expect(dot(outPalmZ(out), VIEW.F)).toBeGreaterThan(0.99);
  });

  it('mão esquerda: o mínimo vai para −R (dorso visível, polegar à direita)', () => {
    const leftShape = HAND.map((p) => ({ x: -p.x, y: p.y, z: p.z }));
    const out = place(leftShape, UP, 'left');
    expect(out[TIP].x).toBeCloseTo(TIP_AT.x, 9);
    expect(out[17].x).toBeLessThan(out[5].x);
    // os dedos ainda apontam para cima na tela; a palma (curvatura) para +F
    expect(dot(unit(sub(out[9], out[0])), VIEW.U)).toBeGreaterThan(0.9);
    expect(dot(sub(out[8], out[5]), VIEW.F)).toBeGreaterThan(0);
  });

  it('yRot = π: palma para −F; os dedos continuam em U', () => {
    const out = place(HAND, UP, 'right', Math.PI);
    expect(dot(outPalmZ(out), VIEW.F)).toBeLessThan(-0.99);
    expect(dot(unit(sub(out[9], out[0])), VIEW.U)).toBeGreaterThan(0.99);
  });

  it('yRot = ±π/2: eixo dos nós ao longo de ±F', () => {
    const plus = place(HAND, UP, 'right', Math.PI / 2);
    expect(dot(unit(sub(plus[17], plus[5])), VIEW.F)).toBeGreaterThan(0.99);
    expect(dot(unit(sub(plus[9], plus[0])), VIEW.U)).toBeGreaterThan(0.99);
    const minus = place(HAND, UP, 'right', -Math.PI / 2);
    expect(dot(unit(sub(minus[17], minus[5])), VIEW.F)).toBeLessThan(-0.99);
    expect(dot(unit(sub(minus[9], minus[0])), VIEW.U)).toBeGreaterThan(0.99);
  });

  it('mão esquerda, yRot = ±π/2: o mesmo tilt em F (5–17 espelhado em R)', () => {
    const leftShape = HAND.map((p) => ({ x: -p.x, y: p.y, z: p.z }));
    const plus = place(leftShape, UP, 'left', Math.PI / 2);
    expect(dot(unit(sub(plus[17], plus[5])), VIEW.F)).toBeGreaterThan(0.99);
    expect(dot(unit(sub(plus[9], plus[0])), VIEW.U)).toBeGreaterThan(0.99);
    const minus = place(leftShape, UP, 'left', -Math.PI / 2);
    expect(dot(unit(sub(minus[17], minus[5])), VIEW.F)).toBeLessThan(-0.99);
    expect(dot(unit(sub(minus[9], minus[0])), VIEW.U)).toBeGreaterThan(0.99);
  });

  it('mão esquerda, yRot = π: palma para −F, como na direita', () => {
    const leftShape = HAND.map((p) => ({ x: -p.x, y: p.y, z: p.z }));
    const out = place(leftShape, UP, 'left', Math.PI);
    expect(dot(sub(out[8], out[5]), VIEW.F)).toBeLessThan(0);
    expect(dot(unit(sub(out[9], out[0])), VIEW.U)).toBeGreaterThan(0.99);
  });

  it('a escala encolhe a mão em torno da ponta', () => {
    const full: P3[] = [];
    placeHandViewLocked(HAND, UP, TIP_AT, VIEW, 1, 'right', full);
    const small = place(HAND);
    const span = (p: P3[]) => len(sub(p[0], p[12]));
    expect(span(small) / span(full)).toBeCloseTo(SCALE, 9);
  });

  it('pinTip desloca a mão inteira para a ponta cair no alvo, sem mudar a forma', () => {
    const out = place(HAND);
    const before = len(sub(out[0], out[12]));
    for (const p of out) { p.x += 0.04; p.y -= 0.02; p.z += 0.01; }
    pinTip(out, TIP_AT);
    expect(out[TIP].x).toBeCloseTo(TIP_AT.x, 9);
    expect(out[TIP].y).toBeCloseTo(TIP_AT.y, 9);
    expect(out[TIP].z).toBeCloseTo(TIP_AT.z, 9);
    expect(len(sub(out[0], out[12]))).toBeCloseTo(before, 9);
  });
});
