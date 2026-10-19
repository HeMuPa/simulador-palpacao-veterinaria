import { describe, expect, it } from 'vitest';
import { buildTopology } from '../src/physics/gridTopology';
import { Embedding } from '../src/physics/embedding';
import { applyBladderParams, createBladder, createKidney } from '../src/physics/organs';
import { DEFAULT_BLADDER, DEFAULT_KIDNEY } from '../src/physics/params';
import { allFinite, loadGrids, pressCurve } from './helpers';

const grids = loadGrids();
const MM = 0.001;

describe('malha de física', () => {
  it('gera nós, molas, tetraedros e superfície fechada para cada órgão', () => {
    for (const id of ['kidney_right', 'kidney_left', 'bladder']) {
      const topo = buildTopology(grids[id]);
      expect(topo.nodeCount).toBeGreaterThan(300);
      expect(topo.tets.length / 4).toBe(grids[id].active.length * 6);
      expect(topo.springA.length).toBeGreaterThan(topo.nodeCount * 3);
      // superfície fechada: volume pelas faces = volume das células
      const body = createKidney(grids[id], DEFAULT_KIDNEY);
      const cells = grids[id].active.length * topo.h ** 3;
      expect(body.volume(body.xRest) / cells).toBeCloseTo(1, 6);
    }
  });

  it('a incorporação reproduz exatamente pontos dentro e fora do volume', () => {
    const topo = buildTopology(grids.kidney_left);
    const pts = new Float32Array(3 * 200);
    for (let i = 0; i < pts.length; i++) {
      const c = i % 3;
      pts[i] = topo.origin[c] + Math.random() * topo.dims[c] * topo.h;
    }
    const emb = new Embedding(topo, pts);
    const out = new Float32Array(pts.length);
    emb.apply(topo.rest, out);
    for (let i = 0; i < pts.length; i++) expect(out[i]).toBeCloseTo(pts[i], 6);
  });
});

describe('rim', () => {
  it('fica parado sem carga', () => {
    const body = createKidney(grids.kidney_left, DEFAULT_KIDNEY);
    for (let s = 0; s < 500; s++) body.step();
    let maxMove = 0;
    for (let i = 0; i < body.x.length; i++) maxMove = Math.max(maxMove, Math.abs(body.x[i] - body.xRest[i]));
    expect(maxMove).toBeLessThan(1e-9);
  });

  it('resiste mais quanto mais fundo (curva monotônica e na faixa calibrada)', () => {
    const body = createKidney(grids.kidney_left, DEFAULT_KIDNEY);
    const forces = pressCurve(body, [2, 4, 6, 8].map((d) => d * MM));
    for (let i = 1; i < forces.length; i++) expect(forces[i]).toBeGreaterThan(forces[i - 1]);
    expect(forces[3]).toBeGreaterThan(0.8);
    expect(forces[3]).toBeLessThan(3);
    expect(allFinite(body)).toBe(true);
  });

  it('dobrar a rigidez (K1) aproximadamente dobra a força', () => {
    const soft = pressCurve(createKidney(grids.kidney_left, DEFAULT_KIDNEY), [6 * MM])[0];
    const hard = pressCurve(createKidney(grids.kidney_left, { ...DEFAULT_KIDNEY, k1: 2 * DEFAULT_KIDNEY.k1 }), [6 * MM])[0];
    expect(hard / soft).toBeGreaterThan(1.7);
    expect(hard / soft).toBeLessThan(2.3);
  });

  it('não explode nos extremos dos controles', () => {
    for (const p of [
      { ...DEFAULT_KIDNEY, k1: 200000, beta: 10, damping: 0.05 },
      { ...DEFAULT_KIDNEY, k1: 500, beta: 0, damping: 1, support: 0 },
      { ...DEFAULT_KIDNEY, epsC: 0.05, beta: 10 },
    ]) {
      const body = createKidney(grids.kidney_right, p);
      const f = pressCurve(body, [5 * MM, 12 * MM], 0.006, 800);
      expect(allFinite(body)).toBe(true);
      expect(f[1]).toBeGreaterThan(f[0]);
    }
  });
});

describe('bexiga', () => {
  it('cheia é bem mais rígida e maior que vazia', () => {
    const empty = createBladder(grids.bladder, { ...DEFAULT_BLADDER, fullness: 0 });
    const full = createBladder(grids.bladder, { ...DEFAULT_BLADDER, fullness: 1 });
    expect(full.volume() / empty.volume()).toBeCloseTo(3, 1);
    const fe = pressCurve(empty, [6 * MM])[0];
    const ff = pressCurve(full, [6 * MM])[0];
    expect(ff / fe).toBeGreaterThan(1.8);
    expect(allFinite(full) && allFinite(empty)).toBe(true);
  });

  it('mudar o enchimento em tempo real mantém o corpo estável', () => {
    const body = createBladder(grids.bladder, DEFAULT_BLADDER);
    for (const f of [0, 0.5, 1, 0.2]) {
      applyBladderParams(body, { ...DEFAULT_BLADDER, fullness: f });
      for (let s = 0; s < 300; s++) body.step();
      expect(allFinite(body)).toBe(true);
    }
  });

  it('não explode com pressão máxima', () => {
    const body = createBladder(grids.bladder, { ...DEFAULT_BLADDER, fullness: 1, pressure: 500000, k1: 100000 });
    const f = pressCurve(body, [4 * MM, 10 * MM], 0.006, 800);
    expect(allFinite(body)).toBe(true);
    expect(f[1]).toBeGreaterThan(f[0]);
  });
});
