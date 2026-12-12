import { describe, expect, it } from 'vitest';
import {
  assessFraming, gaugePosition, measureHand, PALM_MAX, PALM_MIN,
} from '../src/app/handFraming';
import {
  KIDNEY_N, MOVE_TARGETS, TUTORIAL_STEPS, makeSteps, type TutorialInput,
} from '../src/ui/tutorial';

const ASPECT = 16 / 9;
type V3 = { x: number; y: number; z: number };

interface Pose {
  cx?: number; cy?: number;
  /** Palma (pulso → base do médio) de frente, como fração da altura da imagem. */
  palm?: number;
  /** Virada para o lado (em torno da vertical), inclinada para trás e girada na imagem (graus). */
  yaw?: number; pitch?: number; roll?: number;
  /** Dobra de cada dedo em cada junta (indicador, médio, anelar, mínimo; graus). */
  bent?: number[];
}

/**
 * Mão sintética: forma 3D em metros (como os worldLandmarks) e a projeção dela na imagem
 * (landmarks normalizados), com o centro dos pontos em (cx, cy).
 */
function hand(p: Pose = {}): { image: { x: number; y: number }[]; world: V3[] } {
  const { cx = 0.5, cy = 0.5, palm = 0.2, yaw = 0, pitch = 0, roll = 0, bent = [0, 0, 0, 0] } = p;
  const m: V3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  [[-0.025, 0.02], [-0.04, 0.035], [-0.05, 0.05], [-0.058, 0.065]].forEach(([x, y], k) => { m[1 + k] = { x, y, z: 0 }; });
  const mcp = [[5, -0.025, 0.09], [9, 0, 0.093], [13, 0.02, 0.088], [17, 0.038, 0.078]];
  const len = [[0.04, 0.025, 0.02], [0.045, 0.028, 0.022], [0.042, 0.026, 0.021], [0.032, 0.02, 0.018]];
  mcp.forEach(([i, x, y], f) => {
    let cur: V3 = { x, y, z: 0 };
    m[i] = cur;
    for (let j = 0; j < 3; j++) {
      const a = (bent[f] * j * Math.PI) / 180; // a 1ª falange segue a palma; dobra nas duas juntas
      cur = { x: cur.x, y: cur.y + len[f][j] * Math.cos(a), z: cur.z - len[f][j] * Math.sin(a) };
      m[i + 1 + j] = cur;
    }
  });
  const r = (d: number) => (d * Math.PI) / 180;
  const world = m.map(({ x, y, z }) => {
    // inclina para trás (eixo x), vira para o lado (eixo y), gira na imagem (eixo z)
    let c = Math.cos(r(pitch)), s = Math.sin(r(pitch));
    [y, z] = [y * c - z * s, y * s + z * c];
    c = Math.cos(r(yaw)); s = Math.sin(r(yaw));
    [x, z] = [x * c + z * s, -x * s + z * c];
    c = Math.cos(r(roll)); s = Math.sin(r(roll));
    [x, y] = [x * c - y * s, x * s + y * c];
    return { x, y, z };
  });
  const k = palm / 0.093;
  const img = world.map((q) => ({ x: q.x * k, y: -q.y * k })); // imagem: y para baixo, unidades da altura
  const mx = img.reduce((a, q) => a + q.x, 0) / 21, my = img.reduce((a, q) => a + q.y, 0) / 21;
  const image = img.map((q) => ({ x: (q.x - mx) / ASPECT + cx, y: q.y - my + cy }));
  return { image, world };
}
const frame = (p: Pose = {}) => { const h = hand(p); return assessFraming(h.image, ASPECT, h.world); };
const measure = (p: Pose = {}) => { const h = hand(p); return measureHand(h.image, ASPECT, h.world)!; };

describe('enquadramento da mão', () => {
  it('reconhece cada situação', () => {
    expect(assessFraming(null, ASPECT)).toBe('sem-mao');
    expect(frame()).toBe('ok');
    expect(frame({ palm: 0.27 })).toBe('ok');
    expect(frame({ palm: 0.08 })).toBe('longe');
    expect(frame({ palm: 0.37 })).toBe('perto');
    expect(frame({ cx: 0.82 })).toBe('fora-do-centro');
    const edge = hand();
    edge.image[4] = { x: 0.01, y: 0.5 };
    expect(assessFraming(edge.image, ASPECT, edge.world)).toBe('borda');
  });

  it('o medidor põe a faixa boa centrada (30% a 70%)', () => {
    expect(gaugePosition(PALM_MIN)).toBeCloseTo(0.3, 6);
    expect(gaugePosition(PALM_MAX)).toBeCloseTo(0.7, 6);
    expect(gaugePosition(Math.sqrt(PALM_MIN * PALM_MAX))).toBeCloseTo(0.5, 6);
    expect(gaugePosition(0.01)).toBe(0);
    expect(gaugePosition(2)).toBe(1);
  });

  it('mão aberta: o indicador e pelo menos 3 dedos esticados', () => {
    expect(measure().openFingers).toBe(4);
    expect(measure({ bent: [15, 15, 15, 15] }).openFingers).toBe(4); // relaxada
    expect(frame({ bent: [80, 80, 80, 80] })).toBe('fechada'); // punho
    expect(frame({ bent: [0, 80, 80, 80] })).toBe('fechada'); // apontando
    expect(frame({ bent: [80, 0, 0, 0] })).toBe('fechada'); // indicador dobrado
    expect(frame({ bent: [0, 0, 0, 80] })).toBe('ok'); // mindinho dobrado
  });

  it('mede a inclinação da palma pelo encurtamento na imagem', () => {
    expect(measure().tiltDeg!).toBeLessThan(0.01);
    expect(measure({ yaw: 40 }).tiltDeg!).toBeGreaterThan(33);
    expect(measure({ yaw: 40 }).tiltDeg!).toBeLessThan(45);
    expect(measure({ pitch: 40 }).tiltDeg!).toBeGreaterThan(33);
    expect(measure({ yaw: 40, roll: 30 }).tiltDeg!).toBeCloseTo(measure({ yaw: 40 }).tiltDeg!, 6);
    expect(frame({ yaw: 15 })).toBe('ok');
    expect(frame({ yaw: 55 })).toBe('inclinada');
    expect(frame({ pitch: 55 })).toBe('inclinada');
    expect(frame({ yaw: -55 })).toBe('inclinada');
  });

  it('a distância não muda ao inclinar a mão', () => {
    expect(measure({ pitch: 40 }).palm).toBeCloseTo(0.2, 2);
    expect(measure({ yaw: 40 }).palm).toBeCloseTo(0.2, 2);
    expect(frame({ palm: 0.27, pitch: 30 })).toBe('ok');
  });

  it('sem a forma 3D, não julga a inclinação', () => {
    const h = hand({ yaw: 55 });
    expect(measureHand(h.image, ASPECT, null)!.tiltDeg).toBeNull();
  });

  it('mede se a mão está em pé', () => {
    expect(measure().rollDeg).toBeCloseTo(0, 6);
    expect(measure({ roll: 45 }).rollDeg).toBeCloseTo(45, 6);
    expect(frame({ roll: 25 })).toBe('ok');
    expect(frame({ roll: -50 })).toBe('girada');
  });
});

const base: TutorialInput = {
  handVisible: true, dx: 0, dy: 0, contacting: false,
  cameraAlpha: 0, cameraBeta: 1, cameraRadius: 1, view: 'gato', kidneyForceN: 0,
};
const DT = 1 / 60;

/** Roda um passo por `seconds` com a entrada dada por `at(t)`; devolve se concluiu. */
function run(
  step: { update(i: TutorialInput, dt: number): { done: boolean } },
  seconds: number,
  at: (t: number) => Partial<TutorialInput>,
): boolean {
  for (let t = 0; t < seconds; t += DT) if (step.update({ ...base, ...at(t) }, DT).done) return true;
  return false;
}

describe('passos do tutorial', () => {
  const steps = makeSteps();

  it('ordem: mover, encostar (R), girar, raio-x, rim e fim', () => {
    expect(TUTORIAL_STEPS).toEqual(['mover', 'recentrar', 'girar', 'raiox', 'rim', 'fim']);
  });

  it('mover: parado não conclui; passar pelos alvos em ordem conclui', () => {
    expect(run(steps.mover(), 3, () => ({ dx: 0.01, dy: -0.01 }))).toBe(false);
    const s = steps.mover();
    expect(s.target?.()).toMatchObject({ index: 0, total: MOVE_TARGETS.length });
    let done = false;
    for (const t of MOVE_TARGETS) done = run(s, 0.2, () => ({ dx: t.dx + 0.02, dy: t.dy - 0.02 }));
    expect(done).toBe(true);
    expect(s.target?.()).toBeNull();
  });

  it('mover: o alvo errado não conta', () => {
    const s = steps.mover();
    expect(run(s, 0.5, () => ({ dx: MOVE_TARGETS[1].dx, dy: MOVE_TARGETS[1].dy }))).toBe(false);
    expect(s.target?.()?.index).toBe(0);
  });

  it('recentrar: conclui com o evento', () => {
    const s = steps.recentrar();
    expect(run(s, 0.2, () => ({}))).toBe(false);
    s.notify?.('recentrar');
    expect(run(s, 0.1, () => ({}))).toBe(true);
  });

  it('girar: conclui girando a câmera', () => {
    expect(run(steps.girar(), 2, () => ({}))).toBe(false);
    expect(run(steps.girar(), 2, (t) => ({ cameraAlpha: t }))).toBe(true);
  });

  it('raio-x e rim', () => {
    expect(run(steps.raiox(), 0.1, () => ({ view: 'raiox' }))).toBe(true);
    expect(run(steps.rim(), 1, () => ({ kidneyForceN: KIDNEY_N * 0.5, contacting: true }))).toBe(false);
    expect(run(steps.rim(), 1, () => ({ kidneyForceN: KIDNEY_N * 1.5, contacting: true }))).toBe(true);
  });
});
