import { describe, expect, it } from 'vitest';
import {
  HAND_TREE, HandLift, HandPoseSolver, TIP, camToUser, chiralityScore, focalPx, projectHand, reprojectionError, solveHandTranslation, tipInCamera,
  type HandPose, type P3,
} from '../src/app/handPose';

const W = 1280, H = 720;
const F = focalPx(W, 65);

/** Mão sintética (m, centrada, eixos da webcam): palma ~8 cm, dedos até ~18 cm. */
const HAND: P3[] = Array.from({ length: 21 }, (_, i) => {
  const finger = i === 0 ? -1 : Math.floor((i - 1) / 4);
  const joint = i === 0 ? 0 : ((i - 1) % 4) + 1;
  const x = finger < 0 ? 0 : (finger - 2) * 0.02;
  const y = finger < 0 ? 0.05 : 0.01 - joint * 0.025;
  const z = finger < 0 ? 0 : -joint * 0.006;
  return { x, y, z };
});

function rotate(p: P3, yaw: number, pitch: number): P3 {
  const x1 = p.x * Math.cos(yaw) + p.z * Math.sin(yaw), z1 = -p.x * Math.sin(yaw) + p.z * Math.cos(yaw);
  const y2 = p.y * Math.cos(pitch) - z1 * Math.sin(pitch), z2 = p.y * Math.sin(pitch) + z1 * Math.cos(pitch);
  return { x: x1, y: y2, z: z2 };
}

function project(world: P3[], T: P3) {
  return world.map((p) => ({
    x: ((p.x + T.x) / (p.z + T.z)) * F / W + 0.5,
    y: ((p.y + T.y) / (p.z + T.z)) * F / H + 0.5,
  }));
}

const GAINS = { lateralGain: 1, depthGain: 1, handScale: 1 };
const dist = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

describe('solveHandTranslation', () => {
  it('recupera a translação exata de uma projeção sem ruído', () => {
    const T = { x: 0.04, y: -0.02, z: 0.5 };
    const t = solveHandTranslation(project(HAND, T), HAND, W, H, F)!;
    expect(t.x).toBeCloseTo(T.x, 6);
    expect(t.y).toBeCloseTo(T.y, 6);
    expect(t.z).toBeCloseTo(T.z, 6);
    expect(reprojectionError(project(HAND, T), HAND, t, W, H, F)).toBeLessThan(1e-6);
  });

  it('girar a mão não muda a distância', () => {
    for (const [yaw, pitch] of [[0, 0], [0.6, 0], [0, 0.6], [0.5, -0.4]]) {
      const w = HAND.map((p) => rotate(p, yaw, pitch));
      expect(solveHandTranslation(project(w, { x: 0, y: 0, z: 0.45 }), w, W, H, F)!.z).toBeCloseTo(0.45, 6);
    }
  });

  it('recusa entrada degenerada', () => {
    expect(solveHandTranslation([], [], W, H, F)).toBeNull();
  });
});

describe('HandPoseSolver', () => {
  // mão com os dedos curvados: a curvatura define a lateralidade (o sinal de chiralityScore)
  const curled = HAND.map((p) => rotate(p, 0.5, 0.3));
  const sign = Math.sign(chiralityScore(curled));
  const sideOf = (s: number): 'right' | 'left' => (s > 0 ? 'right' : 'left');
  const img = project(curled, { x: 0, y: 0, z: 0.5 });
  const inverted = curled.map((p) => ({ ...p, z: -p.z }));

  it('a curvatura dos dedos tem lateralidade definida (o teste faz sentido)', () => {
    expect(Math.abs(chiralityScore(curled))).toBeGreaterThan(0.4);
    expect(Math.sign(chiralityScore(inverted))).toBe(-sign);
  });

  it('z coerente com o lado: usa como veio', () => {
    const solver = new HandPoseSolver();
    const pose = solver.solve(img, curled, W, H, F, sideOf(sign))!;
    expect(solver.zFlipped).toBe(false);
    expect(pose.T.z).toBeCloseTo(0.5, 6);
    expect(pose.shape[TIP].z).toBeCloseTo(curled[TIP].z, 9);
  });

  it('z invertido pelo MediaPipe (curvatura contradiz o lado): corrige', () => {
    const solver = new HandPoseSolver();
    const pose = solver.solve(img, inverted, W, H, F, sideOf(sign))!;
    expect(solver.zFlipped).toBe(true);
    expect(pose.shape[TIP].z).toBeCloseTo(curled[TIP].z, 9);
    expect(pose.T.z).toBeCloseTo(0.5, 6);
  });

  it('mão espalmada (sem curvatura) mantém a última decisão', () => {
    const solver = new HandPoseSolver();
    solver.solve(img, inverted, W, H, F, sideOf(sign));
    const flat = curled.map((p) => ({ ...p, z: 0 }));
    solver.solve(project(flat, { x: 0, y: 0, z: 0.5 }), flat, W, H, F, sideOf(sign));
    expect(solver.zFlipped).toBe(true);
  });

  it('sem lado informado depois de uma inversão: não aplica a inversão antiga', () => {
    const solver = new HandPoseSolver();
    solver.solve(img, inverted, W, H, F, sideOf(sign));
    expect(solver.zFlipped).toBe(true);
    const pose = solver.solve(img, curled, W, H, F)!;
    expect(pose.shape[TIP].z).toBeCloseTo(curled[TIP].z, 9);
  });

  it('sem lado informado: não mexe no z', () => {
    const solver = new HandPoseSolver();
    const pose = solver.solve(img, inverted, W, H, F)!;
    expect(solver.zFlipped).toBe(false);
    expect(pose.shape[TIP].z).toBeCloseTo(inverted[TIP].z, 9);
  });
});

describe('HandLift (mão 3D pelos pontos 2D e comprimentos dos ossos)', () => {
  const T = { x: 0.02, y: 0.01, z: 0.6 };
  /** landmarks normalizados com a profundidade relativa do MediaPipe (só o sentido importa) */
  const landmarks = (world: P3[]) => project(world, T).map((p, i) => ({ ...p, z: world[i].z - world[0].z }));
  const dirAngle = (a: P3[], b: P3[], i: number, j: number) => {
    const u = { x: a[j].x - a[i].x, y: a[j].y - a[i].y, z: a[j].z - a[i].z };
    const v = { x: b[j].x - b[i].x, y: b[j].y - b[i].y, z: b[j].z - b[i].z };
    const c = (u.x * v.x + u.y * v.y + u.z * v.z) / (Math.hypot(u.x, u.y, u.z) * Math.hypot(v.x, v.y, v.z));
    return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
  };
  const learned = () => { const l = new HandLift(); for (let k = 0; k < 10; k++) l.learn(HAND); return l; };

  it('só aprende com a palma de frente para a câmera e só reconstrói depois de aprender', () => {
    const l = new HandLift(), out: P3[] = [];
    expect(l.lift(landmarks(HAND), W, H, out)).toBe(false);
    const edgeOn = HAND.map((p) => rotate(p, 1.4, 0)); // palma quase de perfil
    for (let k = 0; k < 10; k++) l.learn(edgeOn);
    expect(l.ready).toBe(false);
    for (let k = 0; k < 10; k++) l.learn(HAND);
    expect(l.ready).toBe(true);
    HAND_TREE.forEach(([i, j], k) => expect(l.lengths[k]).toBeCloseTo(dist(HAND[i], HAND[j]), 9));
  });

  it('mão deitada com os dedos apontando para a câmera: reconstrói a direção de cada osso', () => {
    const l = learned(), out: P3[] = [];
    const lying = HAND.map((p) => rotate(p, 0.2, -1.2)); // ~70° para a câmera
    expect(l.lift(landmarks(lying), W, H, out)).toBe(true);
    for (const [i, j] of HAND_TREE) expect(dirAngle(out, lying, i, j)).toBeLessThan(8);
  });

  it('mão reta de frente: os dedos saem retos mesmo que o 3D do MediaPipe os diga curvados', () => {
    const l = learned(), out: P3[] = [];
    const straight = HAND.map((p) => ({ ...p, z: 0 })); // dedos retos no plano da imagem
    // profundidade relativa "curvada" (como o MediaPipe faz): só dá o sentido; o tamanho vem do 2D
    const lm = project(straight, T).map((p, i) => ({ ...p, z: -0.01 * i }));
    expect(l.lift(lm, W, H, out)).toBe(true);
    const bend = (a: number, b: number, c: number) => {
      const u = { x: out[b].x - out[a].x, y: out[b].y - out[a].y, z: out[b].z - out[a].z };
      const v = { x: out[c].x - out[b].x, y: out[c].y - out[b].y, z: out[c].z - out[b].z };
      const cos = (u.x * v.x + u.y * v.y + u.z * v.z) / (Math.hypot(u.x, u.y, u.z) * Math.hypot(v.x, v.y, v.z));
      return Math.acos(Math.min(1, cos)) * 180 / Math.PI;
    };
    // o HAND sintético tem uma curvatura leve; reto no plano = juntas quase sem dobra
    for (const [a, b, c] of [[5, 6, 7], [6, 7, 8], [9, 10, 11], [10, 11, 12]]) expect(bend(a, b, c)).toBeLessThan(12);
  });
});

describe('projeção na clínica', () => {
  const poseAt = (T: P3): HandPose => ({ T, shape: HAND.map((p) => ({ ...p })) });
  const origin = tipInCamera(poseAt({ x: 0, y: 0, z: 0.5 }));

  it('no Recentrar a ponta do indicador fica na casa', () => {
    const out: P3[] = [];
    projectHand(poseAt({ x: 0, y: 0, z: 0.5 }), origin, GAINS, out);
    expect(dist(out[TIP], { x: 0, y: 0, z: 0 })).toBeLessThan(1e-12);
  });

  it('aproximar a mão da webcam leva a mão para a frente (para dentro da cena)', () => {
    const out: P3[] = [];
    projectHand(poseAt({ x: 0, y: 0, z: 0.45 }), origin, GAINS, out);
    expect(out[TIP].z).toBeCloseTo(0.05, 9);
    projectHand(poseAt({ x: 0, y: 0, z: 0.45 }), origin, { ...GAINS, depthGain: 2 }, out);
    expect(out[TIP].z).toBeCloseTo(0.1, 9);
  });

  it('a mão para a direita do usuário (esquerda da imagem) vai para a direita na cena; cima é cima', () => {
    const out: P3[] = [];
    projectHand(poseAt({ x: -0.03, y: -0.02, z: 0.5 }), origin, GAINS, out);
    expect(out[TIP].x).toBeCloseTo(0.03, 9);
    expect(out[TIP].y).toBeCloseTo(0.02, 9);
  });

  it('o tamanho da mão não muda com a distância à webcam (só a posição)', () => {
    const near: P3[] = [], far: P3[] = [];
    projectHand(poseAt({ x: 0, y: 0, z: 0.35 }), origin, GAINS, near);
    projectHand(poseAt({ x: 0, y: 0, z: 0.6 }), origin, GAINS, far);
    const span = (pts: P3[]) => dist(pts[0], pts[12]);
    expect(span(near)).toBeCloseTo(dist(HAND[0], HAND[12]), 9);
    expect(span(far)).toBeCloseTo(span(near), 9);
    projectHand(poseAt({ x: 0, y: 0, z: 0.5 }), origin, { ...GAINS, handScale: 0.5 }, near);
    expect(span(near)).toBeCloseTo(dist(HAND[0], HAND[12]) / 2, 9);
  });

  it('vista da câmera virtual, a mão parece menor ao se aproximar da webcam (não maior)', () => {
    // câmera virtual 0,6 m atrás da casa, olhando para a frente (+z do usuário)
    const apparent = (Tz: number) => {
      const out: P3[] = [];
      projectHand(poseAt({ x: 0, y: 0, z: Tz }), origin, GAINS, out);
      const sx = (p: P3) => p.x / (p.z + 0.6), sy = (p: P3) => p.y / (p.z + 0.6);
      return Math.hypot(sx(out[0]) - sx(out[12]), sy(out[0]) - sy(out[12]));
    };
    expect(apparent(0.4)).toBeLessThan(apparent(0.5));
    expect(apparent(0.5)).toBeLessThan(apparent(0.6));
  });

  it('a palma virada para a webcam aparece de costas para a câmera virtual (como a própria mão)', () => {
    // dedos com z negativo na webcam (mais perto dela que o punho) → na cena, dedos à frente do punho
    const out: P3[] = [];
    projectHand(poseAt({ x: 0, y: 0, z: 0.5 }), origin, GAINS, out);
    expect(out[TIP].z).toBeGreaterThan(out[0].z);
    expect(camToUser({ x: 1, y: 2, z: 3 })).toEqual({ x: -1, y: -2, z: -3 });
  });
});
