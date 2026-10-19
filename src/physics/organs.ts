import { buildTopology, type GridData, type Topology } from './gridTopology';
import { SoftBody } from './softBody';
import {
  BLADDER_EMPTY_SCALE, BLADDER_FULL_SCALE, BLADDER_NECK_RADIUS, KIDNEY_ANCHOR_FRACTION,
  bladderStiffnessGain, type BladderParams, type TissueParams,
} from './params';

/** Rim: retroperitoneal, preso à parede dorsal (+Y). */
export function createKidney(grid: GridData, params: TissueParams): SoftBody {
  const topo = buildTopology(grid);
  // return new SoftBody(topo, params, dorsalAnchors(topo, KIDNEY_ANCHOR_FRACTION));
  return new SoftBody(topo, params, new Uint8Array());
}

/** Bexiga: presa pelo colo (abertura do modelo), com pressão interna. */
export function createBladder(grid: GridData, params: BladderParams): SoftBody {
  const topo = buildTopology(grid);
  if (!grid.neck) throw new Error('physics.json sem o colo da bexiga');
  const body = new SoftBody(topo, params, pointAnchors(topo, grid.neck, BLADDER_NECK_RADIUS), true);
  applyBladderParams(body, params);
  return body;
}

/**
 * Enchimento → volume de repouso, rigidez da parede e pressão da urina.
 * Vazia: pequena e flácida. Cheia: maior, parede tensa e urina quase
 * incompressível, logo bem mais rígida.
 */
export function applyBladderParams(body: SoftBody, p: BladderParams): void {
  const gain = bladderStiffnessGain(p.fullness);
  // a fixação também cresce com o enchimento: cheia, a bexiga fica "presa" entre as vísceras
  body.params = { ...p, k1: p.k1 * gain, support: p.support * (0.25 + 0.75 * p.fullness) };
  const scale = BLADDER_EMPTY_SCALE + p.fullness * (BLADDER_FULL_SCALE - BLADDER_EMPTY_SCALE);
  body.setPressure(scale, p.pressure * p.fullness ** 1.5);
}

function dorsalAnchors(topo: Topology, fraction: number): Uint8Array {
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < topo.nodeCount; k++) {
    const y = topo.rest[k * 3 + 1];
    lo = Math.min(lo, y); hi = Math.max(hi, y);
  }
  const threshold = hi - fraction * (hi - lo);
  const fixed = new Uint8Array(topo.nodeCount);
  for (let k = 0; k < topo.nodeCount; k++) if (topo.rest[k * 3 + 1] >= threshold) fixed[k] = 1;
  return fixed;
}

function pointAnchors(topo: Topology, point: [number, number, number], radius: number): Uint8Array {
  const fixed = new Uint8Array(topo.nodeCount);
  let nearest = 0, best = Infinity;
  for (let k = 0; k < topo.nodeCount; k++) {
    const d = Math.hypot(topo.rest[k * 3] - point[0], topo.rest[k * 3 + 1] - point[1], topo.rest[k * 3 + 2] - point[2]);
    if (d <= radius) fixed[k] = 1;
    if (d < best) { best = d; nearest = k; }
  }
  if (!fixed.some((v) => v)) fixed[nearest] = 1;
  return fixed;
}
