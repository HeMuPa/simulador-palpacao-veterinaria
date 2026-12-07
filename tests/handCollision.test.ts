import { describe, expect, it } from 'vitest';
import { ViewDepthField } from '../src/app/handCollision';

/** Esfera UV fechada (raio r, centro c). */
function sphere(r: number, c = { x: 0, y: 0, z: 0 }, nLat = 48, nLon = 96) {
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= nLat; i++) {
    const th = (i / nLat) * Math.PI;
    for (let j = 0; j < nLon; j++) {
      const ph = (j / nLon) * 2 * Math.PI;
      pos.push(c.x + r * Math.sin(th) * Math.cos(ph), c.y + r * Math.cos(th), c.z + r * Math.sin(th) * Math.sin(ph));
    }
  }
  for (let i = 0; i < nLat; i++) for (let j = 0; j < nLon; j++) {
    const a = i * nLon + j, b = i * nLon + ((j + 1) % nLon), d = a + nLon, e = b + nLon;
    idx.push(a, d, b, b, d, e);
  }
  return new ViewDepthField(Float32Array.from(pos), idx);
}

const R = { x: 1, y: 0, z: 0 }, U = { x: 0, y: 1, z: 0 }, F = { x: 0, y: 0, z: 1 };

describe('ViewDepthField', () => {
  const field = sphere(0.1);
  field.setView(R, U, F);

  it('acha a entrada e a saída do raio da vista', () => {
    const s = field.span({ x: 0, y: 0, z: 0 })!;
    expect(s.entry).toBeCloseTo(-0.1, 3);
    expect(s.exit).toBeCloseTo(0.1, 3);
    const off = field.span({ x: 0.06, y: 0, z: 5 })!;
    expect(off.entry).toBeCloseTo(-0.08, 3);
  });

  it('fora da silhueta não há raio (a mão passa por cima)', () => {
    expect(field.span({ x: 0.2, y: 0, z: 0 })).toBeNull();
    expect(field.pushBack([{ x: 0.2, y: 0, z: 0 }], [-0.01])).toBe(0);
  });

  it('ponto dentro: a mão recua até sair, com a folga do dedo', () => {
    expect(field.pushBack([{ x: 0, y: 0, z: -0.05 }], [-0.01])).toBeCloseTo(0.06, 3);
  });

  it('ponto na frente mas mais perto que a folga: recua só a diferença', () => {
    expect(field.pushBack([{ x: 0, y: 0, z: -0.105 }], [-0.01])).toBeCloseTo(0.005, 3);
    expect(field.pushBack([{ x: 0, y: 0, z: -0.2 }], [-0.01])).toBe(0);
  });

  it('a ponta que palpa pode afundar até o permitido; o resto da mão não', () => {
    const tip = { x: 0, y: 0, z: -0.097 }; // 3 mm dentro
    expect(field.pushBack([tip], [0.004])).toBe(0);
    expect(field.pushBack([tip], [0.002])).toBeCloseTo(0.001, 3);
    expect(field.pushBack([tip, { x: 0.03, y: 0, z: -0.09 }], [0.004, -0.008])).toBeGreaterThan(0.002);
  });

  it('atrás do gato também volta para a frente (um empurrão forte não atravessa)', () => {
    expect(field.pushBack([{ x: 0, y: 0, z: 0.15 }], [-0.01])).toBeCloseTo(0.26, 3);
    // a ponta que palpa para na profundidade permitida, por mais longe que a mão real vá
    expect(field.pushBack([{ x: 0, y: 0, z: 0.3 }], [0.004])).toBeCloseTo(0.396, 3);
  });

  it('vista girada: refaz a grade e mede ao longo da nova direção', () => {
    const f2 = sphere(0.1, { x: 0.3, y: 0, z: 0 });
    f2.setView({ x: 0, y: 0, z: -1 }, U, { x: 1, y: 0, z: 0 });
    const s = f2.span({ x: 0, y: 0, z: 0 })!;
    expect(s.entry).toBeCloseTo(0.2, 3);
    expect(s.exit).toBeCloseTo(0.4, 3);
  });
});
