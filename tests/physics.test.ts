import { describe, expect, it } from 'vitest';
import { buildTopology, REGION } from '../src/physics/gridTopology';
import { Embedding } from '../src/physics/embedding';
import { applyBladderParams, createAbdomen } from '../src/physics/organs';
import { DEFAULT_BLADDER, DEFAULT_KIDNEY } from '../src/physics/params';
import { DT } from '../src/physics/softBody';
import {
  allFinite, bladderFillGrid, defaultMaterials, hangingFaceGrid, loadGrid,
  pressCurve, regionNodes, skinOrganStackGrid,
} from './helpers';

const MM = 0.001;
const TODAY_NODES = 8700;
const TODAY_SPRINGS = 52000;

describe('malha mista', () => {
  it('gera nós, molas, tetraedros e superfície fechada no volume unificado', () => {
    const grid = loadGrid();
    const topo = buildTopology(grid);
    expect(topo.nodeCount).toBeGreaterThan(TODAY_NODES);
    expect(topo.tets.length / 4).toBe(grid.cells.length * 6);
    expect(topo.springA.length).toBeGreaterThan(topo.nodeCount * 3);
    expect(topo.hanging.length).toBeGreaterThan(0);
    const regions = new Set(grid.cells.map((c) => c[4]));
    expect(regions.has(REGION.kidney_right)).toBe(true);
    expect(regions.has(REGION.kidney_left)).toBe(true);
    expect(regions.has(REGION.bladder)).toBe(true);
    expect(regions.has(REGION.fill)).toBe(true);
    expect(regions.has(REGION.skin)).toBe(true);

    const body = createAbdomen(grid, defaultMaterials());
    let cellsVol = 0;
    for (const [, , , level] of grid.cells) cellsVol += (grid.h0 * (1 << level)) ** 3;
    expect(body.volume(body.xRest) / cellsVol).toBeCloseTo(1, 4);
  });

  it('o orçamento de nós/molas fica na ordem de 1–5× os órgãos de hoje, não 10×', () => {
    const topo = buildTopology(loadGrid());
    expect(topo.nodeCount).toBeGreaterThan(TODAY_NODES);
    expect(topo.nodeCount).toBeLessThan(TODAY_NODES * 5);
    expect(topo.springA.length).toBeLessThan(TODAY_SPRINGS * 5);
    expect(topo.nodeCount / TODAY_NODES).toBeLessThan(10);
    expect(topo.springA.length / TODAY_SPRINGS).toBeLessThan(10);
    expect(topo.hanging.length).toBeGreaterThan(100);
  });

  it('a incorporação reproduz pontos dentro do volume (h variável) e congela os de fora', () => {
    const topo = buildTopology(loadGrid());
    const inside: number[] = [];
    for (let n = 0; n < 40; n++) {
      const a = Math.floor(Math.random() * topo.activeCells.length);
      const cell = topo.activeCells[a];
      const s = 1 << topo.cellLevel[a];
      const i = cell % topo.dims[0], j = Math.floor(cell / topo.dims[0]) % topo.dims[1], k = Math.floor(cell / (topo.dims[0] * topo.dims[1]));
      inside.push(
        topo.origin[0] + (i + 0.3 * s) * topo.h0,
        topo.origin[1] + (j + 0.2 * s) * topo.h0,
        topo.origin[2] + (k + 0.4 * s) * topo.h0,
      );
    }
    const pts = Float32Array.from(inside);
    const emb = new Embedding(topo, pts);
    const out = new Float32Array(pts.length);
    emb.apply(topo.rest, out);
    for (let i = 0; i < pts.length; i++) expect(out[i]).toBeCloseTo(pts[i], 5);
  });
});

describe('nós pendurados', () => {
  it('o nó no meio da face grossa permanece no plano dos 4 cantos depois de um passo', () => {
    const body = createAbdomen(hangingFaceGrid(), defaultMaterials());
    const hanging = body.topo.hanging.filter((h) => h.nMasters === 4);
    expect(hanging.length).toBeGreaterThan(0);
    const h = hanging[0];
    // empurra um mestre
    const m = h.masters[0] * 3;
    body.x[m] += 0.001; body.x[m + 1] += 0.0004; body.x[m + 2] -= 0.0007;
    body.step();
    const o = h.node * 3;
    const pred = [0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const mo = h.masters[i] * 3, w = h.weights[i];
      pred[0] += w * body.x[mo]; pred[1] += w * body.x[mo + 1]; pred[2] += w * body.x[mo + 2];
    }
    expect(body.x[o]).toBeCloseTo(pred[0], 12);
    expect(body.x[o + 1]).toBeCloseTo(pred[1], 12);
    expect(body.x[o + 2]).toBeCloseTo(pred[2], 12);
    // o escravo está no envelope convexo da face (média = está no paralelepípedo da face)
    const mins = [Infinity, Infinity, Infinity], maxs = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 4; i++) {
      const mo = h.masters[i] * 3;
      for (let c = 0; c < 3; c++) {
        mins[c] = Math.min(mins[c], body.x[mo + c]);
        maxs[c] = Math.max(maxs[c], body.x[mo + c]);
      }
    }
    for (let c = 0; c < 3; c++) {
      expect(body.x[o + c]).toBeGreaterThanOrEqual(mins[c] - 1e-12);
      expect(body.x[o + c]).toBeLessThanOrEqual(maxs[c] + 1e-12);
    }
  });
});

describe('caminho da força pele → órgão', () => {
  it('sonda na pele desloca nós do órgão (sem contato direto no rim)', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials({
      kidney: { ...DEFAULT_KIDNEY, support: 0 },
      fill: { ...defaultMaterials().fill, support: 50 },
      skin: { ...defaultMaterials().skin, support: 50 },
    }));
    const organ = regionNodes(body, REGION.kidney_left);
    expect(organ.length).toBeGreaterThan(0);
    const rest = organ.map((k) => [body.x[k * 3], body.x[k * 3 + 1], body.x[k * 3 + 2]]);
    pressCurve(body, [4 * MM], 0.006, 250);
    let maxMove = 0;
    for (let i = 0; i < organ.length; i++) {
      const k = organ[i];
      maxMove = Math.max(maxMove, Math.hypot(
        body.x[k * 3] - rest[i][0],
        body.x[k * 3 + 1] - rest[i][1],
        body.x[k * 3 + 2] - rest[i][2],
      ));
    }
    expect(maxMove).toBeGreaterThan(5e-5);
    expect(allFinite(body)).toBe(true);
  });
});

describe('contato na pele', () => {
  it('fica parado sem carga', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
    for (let s = 0; s < 200; s++) body.step();
    let maxMove = 0;
    for (let i = 0; i < body.x.length; i++) maxMove = Math.max(maxMove, Math.abs(body.x[i] - body.xRest[i]));
    expect(maxMove).toBeLessThan(1e-9);
  });

  it('a força cresce com a profundidade', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
    const forces = pressCurve(body, [1 * MM, 2 * MM, 3 * MM], 0.006, 200);
    for (let i = 1; i < forces.length; i++) expect(forces[i]).toBeGreaterThan(forces[i - 1]);
    expect(forces[2]).toBeGreaterThan(0);
    expect(allFinite(body)).toBe(true);
  });

  it('não tunela no raio padrão / DT: nenhum nó atravessa o centro da esfera', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
    const radius = 0.006;
    const rest = body.xRest;
    let yMin = Infinity;
    for (let k = 0; k < body.n; k++) yMin = Math.min(yMin, rest[k * 3 + 1]);
    const cx = 0.002, cy = yMin - (radius - 0.003), cz = 0.002;
    body.probe.active = true;
    body.probe.radius = radius;
    body.probe.center = [cx, cy, cz];
    const steps = Math.round(0.05 / DT);
    for (let s = 0; s < Math.min(steps, 400); s++) body.step();
    let minD = Infinity;
    for (const k of body.topo.surfaceNodes) {
      const d = Math.hypot(body.x[k * 3] - cx, body.x[k * 3 + 1] - cy, body.x[k * 3 + 2] - cz);
      minD = Math.min(minD, d);
    }
    expect(minD).toBeGreaterThan(radius * 0.15);
    expect(allFinite(body)).toBe(true);
  });
});

describe('bexiga', () => {
  it('o enchimento não muda as posições de repouso', () => {
    const grid = bladderFillGrid();
    const empty = createAbdomen(grid, defaultMaterials({ bladder: { ...DEFAULT_BLADDER, fullness: 0 } }));
    const full = createAbdomen(grid, defaultMaterials({ bladder: { ...DEFAULT_BLADDER, fullness: 1 } }));
    expect(Array.from(full.xRest)).toEqual(Array.from(empty.xRest));
    const before = Float64Array.from(empty.xRest);
    applyBladderParams(empty, { ...DEFAULT_BLADDER, fullness: 1 });
    for (let i = 0; i < before.length; i++) expect(empty.xRest[i]).toBe(before[i]);
  });

  it('urina/pressão só movem a região da bexiga (fill quase parado no 1º passo)', () => {
    const body = createAbdomen(bladderFillGrid(), defaultMaterials({
      bladder: {
        ...DEFAULT_BLADDER,
        fullness: 1,
        maxUrineForce: 5,
        pressure: 0,
        k1: 0,
        support: 0,
        beta: 0,
      },
      fill: { ...defaultMaterials().fill, k1: 0, support: 0, beta: 0 },
      kidney: { ...DEFAULT_KIDNEY, k1: 0, support: 0, beta: 0 },
      skin: { ...defaultMaterials().skin, k1: 0, support: 0, beta: 0 },
    }));
    body.step();
    const fill = regionNodes(body, REGION.fill);
    const bladder = regionNodes(body, REGION.bladder);
    let fillForce = 0, bladderForce = 0;
    for (const k of fill) fillForce = Math.max(fillForce, Math.hypot(body.f[k * 3], body.f[k * 3 + 1], body.f[k * 3 + 2]));
    for (const k of bladder) bladderForce = Math.max(bladderForce, Math.hypot(body.f[k * 3], body.f[k * 3 + 1], body.f[k * 3 + 2]));
    expect(bladderForce).toBeGreaterThan(0);
    // nós só-fill (não na interface) não recebem urina
    expect(fillForce).toBeLessThan(bladderForce + 1e-9);
  });

  it('nós da bexiga acima do corte em Y não recebem a força da urina', () => {
    const cut = 0.001;
    const body = createAbdomen(bladderFillGrid(), defaultMaterials({
      bladder: {
        ...DEFAULT_BLADDER,
        fullness: 1,
        maxUrineForce: 5,
        pressure: 0,
        k1: 0,
        support: 0,
        beta: 0,
        urethraY: cut,
      },
      fill: { ...defaultMaterials().fill, k1: 0, support: 0 },
    }));
    body.step();
    let above = 0, forced = 0;
    for (const k of regionNodes(body, REGION.bladder)) {
      const mag = Math.hypot(body.f[k * 3], body.f[k * 3 + 1], body.f[k * 3 + 2]);
      if (body.xRest[k * 3 + 1] > cut) {
        expect(mag).toBe(0);
        above++;
      } else if (mag > 0) forced++;
    }
    expect(above).toBeGreaterThan(0);
    expect(forced).toBeGreaterThan(0);
  });

  it('com a força da urina o volume da bexiga cresce e a solução fica finita', () => {
    const body = createAbdomen(bladderFillGrid(), defaultMaterials({
      bladder: { ...DEFAULT_BLADDER, fullness: 1, support: 50 },
      fill: { ...defaultMaterials().fill, support: 50 },
    }));
    const v0 = body.bladderVolume();
    for (let s = 0; s < 400; s++) body.step();
    expect(body.bladderVolume()).toBeGreaterThan(v0);
    expect(allFinite(body)).toBe(true);
  });
});
