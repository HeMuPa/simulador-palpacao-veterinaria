import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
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
const TODAY_NODES = 2000;
const TODAY_SPRINGS = 12000;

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

  it('incorpora pontos a até um passo da célula ativa e congela os distantes', () => {
    const topo = buildTopology(loadGrid());
    const nx = topo.dims[0], ny = topo.dims[1];
    let a = 0, bestJ = Infinity;
    for (let t = 0; t < topo.activeCells.length; t++) {
      const j = Math.floor(topo.activeCells[t] / nx) % ny;
      if (j < bestJ) { bestJ = j; a = t; }
    }
    const cell = topo.activeCells[a];
    const s = 1 << topo.cellLevel[a];
    const i = cell % nx, j = Math.floor(cell / nx) % ny, k = Math.floor(cell / (nx * ny));
    const cx = topo.origin[0] + (i + 0.5 * s) * topo.h0;
    const yLo = topo.origin[1] + j * topo.h0;
    const cz = topo.origin[2] + (k + 0.5 * s) * topo.h0;
    const near = [cx, yLo - 0.4 * topo.h0, cz];
    const far = [cx, yLo - 5 * topo.h0, cz];
    const pts = Float32Array.from([...near, ...far]);
    const emb = new Embedding(topo, pts);
    expect(emb.nodes[0]).toBeGreaterThanOrEqual(0);
    expect(emb.nodes[4]).toBe(-1);
    const out = new Float32Array(pts.length);
    emb.apply(topo.rest, out);
    expect(out[3]).toBeCloseTo(far[0], 5);
    expect(out[4]).toBeCloseTo(far[1], 5);
    expect(out[5]).toBeCloseTo(far[2], 5);
  });
});

describe('ancoras do tronco', () => {
  it('prende nós na rampa de X e patas baixas quando wrap está no grid', () => {
    const grid = skinOrganStackGrid();
    grid.wrap = { full: [0.001, 0.003], ramp: 0.001, legY: -1 };
    const body = createAbdomen(grid, defaultMaterials());
    const [x0, x1] = grid.wrap.full;
    let rim = 0, free = 0;
    for (let k = 0; k < body.n; k++) {
      const x = body.xRest[k * 3];
      if (x < x0 || x > x1) {
        expect(body.fixed[k]).toBe(1);
        rim++;
      } else if (!body.fixed[k]) free++;
    }
    expect(rim).toBeGreaterThan(0);
    expect(free).toBeGreaterThan(0);
  });

  it('nós da rampa não se mexem com a sonda', () => {
    const grid = loadGrid();
    expect(grid.wrap).toBeDefined();
    const body = createAbdomen(grid, defaultMaterials());
    const rim = [];
    const [x0, x1] = grid.wrap!.full;
    for (let k = 0; k < body.n; k++) {
      const x = body.xRest[k * 3];
      if (body.fixed[k] && (x < x0 || x > x1)) rim.push(k);
    }
    expect(rim.length).toBeGreaterThan(0);
    pressCurve(body, [4 * MM], 0.006, 80);
    for (const k of rim) {
      expect(body.x[k * 3]).toBeCloseTo(body.xRest[k * 3], 5);
      expect(body.x[k * 3 + 1]).toBeCloseTo(body.xRest[k * 3 + 1], 5);
      expect(body.x[k * 3 + 2]).toBeCloseTo(body.xRest[k * 3 + 2], 5);
    }
  });
});

describe('gato e órgãos no mesmo volume', () => {
  it('vértices do tronco do gato incorporam; cabeça fica na pose de bind', async () => {
    const file = path.resolve(__dirname, '../public/assets/cat-body.glb');
    expect(fs.existsSync(file)).toBe(true);
    const doc = await new NodeIO().read(file);
    const mesh = doc.getRoot().listMeshes().find((m) => m.getName() === 'cat_body');
    expect(mesh).toBeTruthy();
    const pos = mesh!.listPrimitives()[0].getAttribute('POSITION')!.getArray()!;
    const topo = buildTopology(loadGrid());
    const wrap = loadGrid().wrap!;
    const samples: number[] = [];
    const tags: Array<'trunk' | 'head'> = [];
    for (let v = 0; v < pos.length / 3; v += Math.max(1, Math.floor(pos.length / 3 / 400))) {
      const x = pos[v * 3], y = pos[v * 3 + 1];
      if (x >= wrap.full[0] && x <= wrap.full[1] && y > wrap.legY) {
        if (tags.filter((t) => t === 'trunk').length < 40) { samples.push(x, y, pos[v * 3 + 2]); tags.push('trunk'); }
      } else if (x < wrap.full[0] - wrap.ramp) {
        if (tags.filter((t) => t === 'head').length < 20) { samples.push(x, y, pos[v * 3 + 2]); tags.push('head'); }
      }
    }
    expect(tags.filter((t) => t === 'trunk').length).toBeGreaterThan(10);
    expect(tags.filter((t) => t === 'head').length).toBeGreaterThan(5);
    const pts = Float32Array.from(samples);
    const emb = new Embedding(topo, pts);
    let trunkEmb = 0, headBind = 0;
    for (let i = 0; i < tags.length; i++) {
      if (tags[i] === 'trunk' && emb.nodes[i * 4] >= 0) trunkEmb++;
      if (tags[i] === 'head' && emb.nodes[i * 4] < 0) headBind++;
    }
    expect(trunkEmb).toBeGreaterThan(tags.filter((t) => t === 'trunk').length * 0.5);
    expect(headBind).toBeGreaterThan(tags.filter((t) => t === 'head').length * 0.5);
  });

  it('sonda ventral no volume unificado move pele e órgão', () => {
    const body = createAbdomen(loadGrid(), defaultMaterials({
      kidney: { ...DEFAULT_KIDNEY, support: 50 },
      fill: { ...defaultMaterials().fill, support: 50 },
      skin: { ...defaultMaterials().skin, support: 50 },
    }));
    body.activationRadius = 0;
    body.activationHeight = 0;
    const skin = regionNodes(body, REGION.skin);
    const organ = regionNodes(body, REGION.kidney_left);
    const skinRest = skin.map((k) => [body.x[k * 3], body.x[k * 3 + 1], body.x[k * 3 + 2]]);
    const organRest = organ.map((k) => [body.x[k * 3], body.x[k * 3 + 1], body.x[k * 3 + 2]]);
    let cx = 0, cz = 0;
    for (const k of organ) { cx += body.xRest[k * 3]; cz += body.xRest[k * 3 + 2]; }
    pressCurve(body, [5 * MM], 0.006, 200, [cx / organ.length, cz / organ.length]);
    const move = (nodes: number[], rest: number[][]) => {
      let max = 0;
      for (let i = 0; i < nodes.length; i++) {
        const k = nodes[i];
        max = Math.max(max, Math.hypot(
          body.x[k * 3] - rest[i][0],
          body.x[k * 3 + 1] - rest[i][1],
          body.x[k * 3 + 2] - rest[i][2],
        ));
      }
      return max;
    };
    expect(move(skin, skinRest)).toBeGreaterThan(1e-4);
    expect(move(organ, organRest)).toBeGreaterThan(5e-5);
    expect(allFinite(body)).toBe(true);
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
    expect(body.x[o]).toBeCloseTo(pred[0], 5);
    expect(body.x[o + 1]).toBeCloseTo(pred[1], 5);
    expect(body.x[o + 2]).toBeCloseTo(pred[2], 5);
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

  it('sem carga a força nos órgãos é nula', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
    for (let s = 0; s < 80; s++) body.step();
    expect(body.organForce[REGION.kidney_left]).toBeLessThan(1e-8);
    expect(body.organForce[REGION.kidney_right]).toBeLessThan(1e-8);
    expect(body.organForce[REGION.bladder]).toBeLessThan(1e-8);
  });

  it('a palpação na pele aplica força no rim, não na bexiga', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials({
      kidney: { ...DEFAULT_KIDNEY, support: 0 },
      fill: { ...defaultMaterials().fill, support: 50 },
      skin: { ...defaultMaterials().skin, support: 50 },
    }));
    pressCurve(body, [3 * MM], 0.006, 250);
    expect(body.organForce[REGION.kidney_left]).toBeGreaterThan(0.01);
    expect(body.organForce[REGION.bladder]).toBeLessThan(1e-8);
    expect(body.organForce[REGION.kidney_right]).toBeLessThan(1e-8);
  });

  it('a força no rim cresce com a profundidade', () => {
    const depths = [1 * MM, 2 * MM, 3 * MM];
    const forces = depths.map((d) => {
      const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
      pressCurve(body, [d], 0.006, 200);
      return body.organForce[REGION.kidney_left];
    });
    for (let i = 1; i < forces.length; i++) expect(forces[i]).toBeGreaterThan(forces[i - 1]);
    expect(forces[2]).toBeGreaterThan(0);
  });
});

describe('contato na pele', () => {
  it('fica parado sem carga', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
    for (let s = 0; s < 200; s++) body.step();
    let maxMove = 0;
    for (let i = 0; i < body.x.length; i++) maxMove = Math.max(maxMove, Math.abs(body.x[i] - body.xRest[i]));
    expect(maxMove).toBeLessThan(1e-6);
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

describe('ilha de ativação', () => {
  function yMin(body: ReturnType<typeof createAbdomen>): number {
    let y = Infinity;
    for (let k = 0; k < body.n; k++) y = Math.min(y, body.xRest[k * 3 + 1]);
    return y;
  }

  function place(body: ReturnType<typeof createAbdomen>, cx: number, cy: number, cz: number): void {
    body.probe.active = true;
    body.probe.radius = 0.006;
    body.probe.center = [cx, cy, cz];
    body.probe.axis = [0, 1, 0];
  }

  it('só o cilindro entra; mola em vizinho não acorda quem nunca foi tocado', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
    body.activationRadius = 0.003;
    body.activationHeight = 0.008;
    const cy = yMin(body) - 0.003;
    place(body, 0.002, cy, 0.002);
    body.step();
    const first = Uint8Array.from(body.active);
    expect(body.activeCount).toBeGreaterThan(0);
    expect(body.activeCount).toBeLessThan(body.n);
    for (let s = 0; s < 80; s++) body.step();
    let untouched = 0;
    for (let k = 0; k < body.n; k++) {
      if (first[k]) continue;
      expect(body.active[k]).toBe(0);
      untouched++;
    }
    expect(untouched).toBeGreaterThan(0);
  });

  it('nó tocado só dorme de volta no repouso, mesmo depois de soltar', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
    body.activationRadius = 0.004;
    body.activationHeight = 0.01;
    const ymin = yMin(body);
    place(body, 0.002, ymin - 0.002, 0.002);
    for (let s = 0; s < 120; s++) body.step();
    const isHanging = body.topo.isHanging;
    let held = -1, maxD = 0;
    for (let k = 0; k < body.n; k++) {
      if (!body.active[k] || isHanging[k]) continue;
      const o = k * 3;
      const d = Math.hypot(body.x[o] - body.xRest[o], body.x[o + 1] - body.xRest[o + 1], body.x[o + 2] - body.xRest[o + 2]);
      if (d > maxD) { maxD = d; held = k; }
    }
    expect(held).toBeGreaterThanOrEqual(0);
    expect(maxD).toBeGreaterThan(1e-4);

    body.probe.active = false;
    body.step();
    expect(body.active[held]).toBe(1);
    expect(body.awake).toBe(true);

    const o = held * 3;
    body.x[o] = body.xRest[o];
    body.x[o + 1] = body.xRest[o + 1];
    body.x[o + 2] = body.xRest[o + 2];
    body.v[o] = body.v[o + 1] = body.v[o + 2] = 0;
    body.step();
    expect(body.active[held]).toBe(0);

    for (let k = 0; k < body.n; k++) {
      const i = k * 3;
      body.x[i] = body.xRest[i];
      body.x[i + 1] = body.xRest[i + 1];
      body.x[i + 2] = body.xRest[i + 2];
      body.v[i] = body.v[i + 1] = body.v[i + 2] = 0;
    }
    body.step();
    expect(body.activeCount).toBe(0);
    expect(body.awake).toBe(false);
  });
});

describe('caixa de atualização', () => {
  it('nós fora da caixa voltam ao repouso e não entram na ilha', () => {
    const body = createAbdomen(skinOrganStackGrid(), defaultMaterials());
    body.activationRadius = 0;
    body.activationHeight = 0;
    for (let k = 0; k < body.n; k++) body.x[k * 3] += 0.002;
    let mid = 0;
    for (let k = 0; k < body.n; k++) mid += body.xRest[k * 3];
    mid /= body.n;
    body.setClipBox([mid, -1, -1], [10, 10, 10]);
    body.step();
    let inside = 0, outside = 0;
    for (let k = 0; k < body.n; k++) {
      const o = k * 3;
      if (body.xRest[o] < mid) {
        expect(body.active[k]).toBe(0);
        expect(body.x[o]).toBeCloseTo(body.xRest[o], 5);
        outside++;
      } else {
        expect(body.active[k]).toBe(1);
        inside++;
      }
    }
    expect(inside).toBeGreaterThan(0);
    expect(outside).toBeGreaterThan(0);
    expect(body.activeCount).toBe(inside);
  });

  it('vértices com bind fora da caixa ficam na pose de bind', () => {
    const topo = buildTopology(loadGrid());
    const nx = topo.dims[0], ny = topo.dims[1];
    const sample = (a: number) => {
      const cell = topo.activeCells[a];
      const s = 1 << topo.cellLevel[a];
      const i = cell % nx, j = Math.floor(cell / nx) % ny, k = Math.floor(cell / (nx * ny));
      return [
        topo.origin[0] + (i + 0.3 * s) * topo.h0,
        topo.origin[1] + (j + 0.2 * s) * topo.h0,
        topo.origin[2] + (k + 0.4 * s) * topo.h0,
      ];
    };
    const p0 = sample(0);
    let p1 = sample(topo.activeCells.length - 1);
    let best = 0;
    for (let a = 1; a < topo.activeCells.length; a += Math.max(1, Math.floor(topo.activeCells.length / 80))) {
      const p = sample(a);
      const d = Math.hypot(p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]);
      if (d > best) { best = d; p1 = p; }
    }
    expect(best).toBeGreaterThan(3 * topo.h0);
    const pts = Float32Array.from([...p0, ...p1]);
    const emb = new Embedding(topo, pts);
    expect(emb.nodes[0]).toBeGreaterThanOrEqual(0);
    expect(emb.nodes[4]).toBeGreaterThanOrEqual(0);
    const deformed = Float64Array.from(topo.rest);
    for (let i = 0; i < deformed.length; i++) deformed[i] += 0.01;
    const out = new Float32Array(pts.length);
    const pad = topo.h0;
    const clip = {
      min: [p0[0] - pad, p0[1] - pad, p0[2] - pad] as [number, number, number],
      max: [p0[0] + pad, p0[1] + pad, p0[2] + pad] as [number, number, number],
    };
    emb.apply(deformed, out, clip);
    expect(out[0]).not.toBeCloseTo(pts[0], 3);
    expect(out[3]).toBeCloseTo(pts[3], 5);
    expect(out[4]).toBeCloseTo(pts[4], 5);
    expect(out[5]).toBeCloseTo(pts[5], 5);
  });
});
