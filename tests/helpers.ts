import fs from 'node:fs';
import path from 'node:path';
import type { GridData } from '../src/physics/gridTopology';
import type { SoftBody } from '../src/physics/softBody';

export function loadGrids(): Record<string, GridData> {
  const file = path.resolve(__dirname, '../public/assets/physics.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Pressiona o corpo com o dedo, de fora para dentro, pelo lado ventral (−Y):
 * do ponto mais ventral perto do centro do órgão, ao longo de +Y.
 * Retorna a força de equilíbrio (N) em cada profundidade (m).
 */
export function pressCurve(body: SoftBody, depths: number[], radius = 0.006, settleSteps = 1200): number[] {
  const rest = body.xRest;
  const n = body.n;
  const centre = [0, 0, 0];
  for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) centre[c] += rest[k * 3 + c] / n;
  // nó mais ventral entre os próximos do centro em X e Z
  let yMin = Infinity;
  for (let k = 0; k < n; k++) {
    const dx = rest[k * 3] - centre[0], dz = rest[k * 3 + 2] - centre[2];
    if (Math.hypot(dx, dz) < body.topo.h * 1.5) yMin = Math.min(yMin, rest[k * 3 + 1]);
  }
  const normal = [0, -1, 0]; // normal externa no ponto de contato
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
  // desce devagar (como um arraste de mouse, ~20 mm/s) e espera acomodar em cada profundidade
  let current = 0;
  const rampSteps = 120; // passos por 1 mm
  for (const depth of depths) {
    const n = Math.max(1, Math.round(((depth - current) / 0.001) * rampSteps));
    for (let s = 1; s <= n; s++) { place(current + ((depth - current) * s) / n); body.step(); }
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
