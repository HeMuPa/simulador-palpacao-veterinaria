import fs from 'node:fs';
import path from 'node:path';
import type { GridData } from '../src/physics/gridTopology';
import { REGION } from '../src/physics/gridTopology';
import {
  DEFAULT_BLADDER, DEFAULT_FILL, DEFAULT_KIDNEY, DEFAULT_SKIN,
  type AbdomenMaterials,
} from '../src/physics/params';
import type { SoftBody } from '../src/physics/softBody';

export function loadGrid(): GridData {
  const file = path.resolve(__dirname, '../public/assets/physics.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function defaultMaterials(over: Partial<AbdomenMaterials> = {}): AbdomenMaterials {
  return {
    kidney: { ...DEFAULT_KIDNEY },
    bladder: { ...DEFAULT_BLADDER },
    fill: { ...DEFAULT_FILL },
    skin: { ...DEFAULT_SKIN },
    ...over,
  };
}

/** Face 2:1: um cubo 4 mm (fill) contra quatro cubos 2 mm (rim). */
export function hangingFaceGrid(): GridData {
  return {
    h0: 0.002,
    origin: [0, 0, 0],
    dims: [4, 2, 2],
    cells: [
      [0, 0, 0, 1, REGION.fill],
      [2, 0, 0, 0, REGION.kidney_right],
      [2, 1, 0, 0, REGION.kidney_right],
      [2, 0, 1, 0, REGION.kidney_right],
      [2, 1, 1, 0, REGION.kidney_right],
    ],
  };
}

/**
 * Pilha ventral → dorsal: pele 4 mm, fill 4 mm, rim 2 mm.
 * O dedo em −Y atinge a pele; a força chega ao órgão pelos nós compartilhados.
 */
export function skinOrganStackGrid(): GridData {
  const organs: Array<[number, number, number, number, number]> = [];
  for (let k = 0; k < 2; k++) for (let j = 4; j < 6; j++) for (let i = 0; i < 2; i++)
    organs.push([i, j, k, 0, REGION.kidney_left]);
  return {
    h0: 0.002,
    origin: [0, 0, 0],
    dims: [2, 6, 2],
    cells: [
      [0, 0, 0, 1, REGION.skin],
      [0, 2, 0, 1, REGION.fill],
      ...organs,
    ],
  };
}

/** Bexiga 2 mm ao lado de fill 4 mm, para isolar pressão/urina. */
export function bladderFillGrid(): GridData {
  const bladder: Array<[number, number, number, number, number]> = [];
  for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++)
    bladder.push([i, j, k, 0, REGION.bladder]);
  return {
    h0: 0.002,
    origin: [0, 0, 0],
    dims: [4, 2, 2],
    cells: [
      ...bladder,
      [2, 0, 0, 1, REGION.fill],
    ],
  };
}

/**
 * Pressiona o corpo com o dedo, de fora para dentro, pelo lado ventral (−Y).
 * Ignora nós presos (rampa do tronco, patas) ao achar a superfície.
 * Retorna a força de equilíbrio (N) em cada profundidade (m).
 */
export function pressCurve(body: SoftBody, depths: number[], radius = 0.006, settleSteps = 400, at?: [number, number]): number[] {
  const rest = body.xRest;
  const centre = [0, 0, 0];
  if (at) { centre[0] = at[0]; centre[2] = at[1]; }
  else {
    let w = 0;
    for (const k of body.topo.surfaceNodes) {
      if (body.fixed[k]) continue;
      for (let c = 0; c < 3; c++) centre[c] += rest[k * 3 + c];
      w++;
    }
    for (let c = 0; c < 3; c++) centre[c] /= w || 1;
  }
  let yMin = Infinity;
  for (const band of [body.topo.h0, 2 * body.topo.h0, 4 * body.topo.h0]) {
    for (const k of body.topo.surfaceNodes) {
      if (body.fixed[k]) continue;
      const d = Math.hypot(rest[k * 3] - centre[0], rest[k * 3 + 2] - centre[2]);
      if (d < band) yMin = Math.min(yMin, rest[k * 3 + 1]);
    }
    if (Number.isFinite(yMin)) break;
  }
  const normal = [0, -1, 0];
  const forces: number[] = [];
  body.reset();
  body.probe.active = true;
  body.probe.radius = radius;
  const place = (depth: number) => {
    for (let c = 0; c < 3; c++) {
      const surface = c === 1 ? yMin : centre[c];
      body.probe.center[c] = surface + normal[c] * (radius - depth);
    }
  };
  let current = 0;
  const rampSteps = 80;
  for (const depth of depths) {
    const steps = Math.max(1, Math.round(((depth - current) / 0.001) * rampSteps));
    for (let s = 1; s <= steps; s++) { place(current + ((depth - current) * s) / steps); body.step(); }
    current = depth;
    for (let s = 0; s < settleSteps; s++) body.step();
    const r = body.reaction;
    forces.push(r[0] * normal[0] + r[1] * normal[1] + r[2] * normal[2]);
  }
  body.probe.active = false;
  return forces;
}

export function allFinite(body: SoftBody): boolean {
  for (const v of body.x) if (!Number.isFinite(v)) return false;
  return true;
}

export function regionNodes(body: SoftBody, region: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < body.n; k++) if (body.topo.nodeRegion[k] === region) out.push(k);
  return out;
}
