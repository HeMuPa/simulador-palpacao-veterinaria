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
  it('o enchimento não muda as posições de repouso', () => {
    const empty = createBladder(grids.bladder, { ...DEFAULT_BLADDER, fullness: 0 });
    const full = createBladder(grids.bladder, { ...DEFAULT_BLADDER, fullness: 1 });
    expect(Array.from(full.xRest)).toEqual(Array.from(empty.xRest));
    const before = Float64Array.from(empty.xRest);
    applyBladderParams(empty, { ...DEFAULT_BLADDER, fullness: 1 });
    for (let i = 0; i < before.length; i++) expect(empty.xRest[i]).toBe(before[i]);
  });

  it('com a força da urina o volume cresce e a solução fica finita', () => {
    const body = createBladder(grids.bladder, { ...DEFAULT_BLADDER, fullness: 1 });
    const v0 = body.volume();
    for (let s = 0; s < 400; s++) body.step();
    expect(body.volume()).toBeGreaterThan(v0);
    expect(allFinite(body)).toBe(true);
  });

  it('nós acima do corte em Y não recebem a força da urina', () => {
    const cut = 0.008;
    const body = createBladder(grids.bladder, {
      ...DEFAULT_BLADDER,
      fullness: 1,
      maxUrineForce: 5,
      pressure: 0,
      k1: 0,
      support: 0,
      beta: 0,
      urethraY: cut,
    });
    body.step();
    let above = 0, forced = 0;
    for (let k = 0; k < body.n; k++) {
      const mag = Math.hypot(body.f[k * 3], body.f[k * 3 + 1], body.f[k * 3 + 2]);
      if (body.xRest[k * 3 + 1] > cut) {
        expect(mag).toBe(0);
        above++;
      } else if (mag > 0) forced++;
    }
    expect(above).toBeGreaterThan(0);
    expect(forced).toBeGreaterThan(0);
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
