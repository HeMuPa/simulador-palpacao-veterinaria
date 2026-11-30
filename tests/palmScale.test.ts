import { describe, expect, it } from 'vitest';
import { palmScaleRatio, palmSpansPx, pixelSpan } from '../src/app/handTracker';

describe('pixelSpan', () => {
  it('usa largura e altura do quadro, não a hipotenusa normalizada', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 0.1, y: 0.1 };
    expect(pixelSpan(a, b, 1280, 720)).toBeCloseTo(Math.hypot(128, 72), 10);
    expect(pixelSpan(a, b, 1280, 720)).not.toBeCloseTo(pixelSpan(a, b, 1, 1) * 1280, 2);
  });
});

describe('palmSpansPx', () => {
  it('mede 0–5, 0–17 e 5–17', () => {
    const hand = Array.from({ length: 21 }, () => ({ x: 0, y: 0 }));
    hand[0] = { x: 0.2, y: 0.5 };
    hand[5] = { x: 0.4, y: 0.5 };
    hand[17] = { x: 0.2, y: 0.7 };
    const spans = palmSpansPx(hand, 1000, 1000);
    expect(spans).not.toBeNull();
    expect(spans![0]).toBeCloseTo(200, 10);
    expect(spans![1]).toBeCloseTo(200, 10);
    expect(spans![2]).toBeCloseTo(Math.hypot(200, 200), 10);
  });

  it('falha se faltar um marco ou o vídeo não tiver tamanho', () => {
    expect(palmSpansPx([{ x: 0, y: 0 }], 640, 480)).toBeNull();
    const hand = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5 }));
    expect(palmSpansPx(hand, 0, 480)).toBeNull();
  });
});

describe('palmScaleRatio', () => {
  it('devolve 1 quando a palma não mudou', () => {
    expect(palmScaleRatio([80, 90, 70], [80, 90, 70])).toBe(1);
  });

  it('usa o máximo das razões e ignora a aresta encurtada', () => {
    const rest = [100, 100, 80];
    const yaw = [100, 98, 20];
    expect(palmScaleRatio(yaw, rest)).toBeCloseTo(1, 10);
    const closer = [130, 40, 100];
    expect(palmScaleRatio(closer, rest)).toBeCloseTo(1.3, 10);
  });

  it('ignora s0 degenerado e cai em 1 se nenhum vão for útil', () => {
    expect(palmScaleRatio([50, 50, 50], [0, 1, 0])).toBe(1);
    expect(palmScaleRatio([50, 50, 50], [0, 0, 0])).toBe(1);
  });
});
