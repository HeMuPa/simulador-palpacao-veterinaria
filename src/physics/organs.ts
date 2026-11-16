import { buildTopology, type GridData, type Topology } from './gridTopology';
import { SoftBody } from './softBody';
import {
  BLADDER_NECK_RADIUS, type AbdomenMaterials, type BladderParams, type TissueParams,
} from './params';

/** Um volume conectado: pele + preenchimento + rins + bexiga. */
export function createAbdomen(grid: GridData, materials: AbdomenMaterials): SoftBody {
  const topo = buildTopology(grid);
  const fixed = grid.neck
    ? pointAnchors(topo, grid.neck, BLADDER_NECK_RADIUS)
    : new Uint8Array(topo.nodeCount);
  if (grid.wrap) applyRimAnchors(topo, fixed, grid.wrap);
  const body = new SoftBody(topo, materials, fixed);
  applyBladderParams(body, materials.bladder);
  return body;
}

/**
 * Enchimento → fração da força máxima da urina, para fora, só no corpo
 * da bexiga (Y de repouso até o corte da uretra). A pressão da urina continua
 * sendo a rigidez volumétrica em direção ao volume de repouso, sem escalar a malha.
 */
export function applyBladderParams(body: SoftBody, p: BladderParams): void {
  body.setRegionParams('bladder', { k1: p.k1, beta: p.beta, epsC: p.epsC, damping: p.damping, support: p.support });
  body.setUrine(p.pressure * p.fullness ** 1.5, p.fullness * p.maxUrineForce, p.urethraY);
}

export function applyKidneyParams(body: SoftBody, p: TissueParams): void {
  body.setRegionParams('kidney_right', p);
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

/**
 * Prende o abdômen ao resto do gato: nós na rampa cranial/caudal (fora de
 * wrap.full) e nós de superfície abaixo de wrap.legY (patas no volume).
 */
function applyRimAnchors(
  topo: Topology,
  fixed: Uint8Array,
  wrap: { full: [number, number]; legY: number },
): void {
  const surface = new Uint8Array(topo.nodeCount);
  for (const n of topo.surfaceNodes) surface[n] = 1;
  const [x0, x1] = wrap.full;
  for (let k = 0; k < topo.nodeCount; k++) {
    const x = topo.rest[k * 3], y = topo.rest[k * 3 + 1];
    if (x < x0 || x > x1) fixed[k] = 1;
    else if (surface[k] && y < wrap.legY) fixed[k] = 1;
  }
}
