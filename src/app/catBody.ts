import { VertexBuffer, type Mesh } from '@babylonjs/core';
import type { Probe } from '../physics/softBody';

/** Até onde (m) um vértice do gato acompanha a pele do modelo de órgãos. */
const REACH = 0.03;
/** Vértices da pele usados por vértice do gato (média ponderada pelo inverso da distância). */
const NEIGHBOURS = 8;
/** Folga (m) entre a pelagem e a esfera do dedo. */
const FINGER_GAP = 0.0005;

/**
 * Corpo do gato (só visual). Não tem física própria: cada vértice perto da pele do modelo
 * de órgãos (a superfície simulada) copia o deslocamento dos vértices de pele mais
 * próximos, com peso que cai até zero em REACH. O tronco do gato foi ajustado para
 * envolver essa pele (tools/prepare-cat.mjs), então o afundamento aparece na pelagem.
 * A pelagem fica ~3 mm por fora da pele: onde a esfera do dedo passaria dela, ela é
 * empurrada para a superfície da esfera, para o dedo não parecer atravessar o gato.
 */
export class CatBody {
  private readonly rest: Float32Array;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly skinRest: Float32Array;
  /** Vértices do gato que se mexem, e para cada um NEIGHBOURS vértices de pele e pesos. */
  private readonly moving: Uint32Array;
  private readonly links: Uint32Array;
  private readonly weights: Float32Array;
  /** Normais: posição soldada de cada vértice (costuras de UV) e faces em volta dos que se mexem. */
  private readonly weldOf: Uint32Array;
  private readonly faces: Uint32Array;
  private readonly writeNormals: Uint32Array;
  private readonly acc: Float32Array;

  constructor(readonly mesh: Mesh, private readonly skin: Mesh) {
    this.rest = Float32Array.from(mesh.getVerticesData(VertexBuffer.PositionKind)!);
    this.positions = Float32Array.from(this.rest);
    this.normals = Float32Array.from(mesh.getVerticesData(VertexBuffer.NormalKind)!);
    this.skinRest = Float32Array.from(skin.getVerticesData(VertexBuffer.PositionKind)!);

    // grade espacial dos vértices de pele
    const cell = REACH;
    const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    const grid = new Map<string, number[]>();
    for (let s = 0; s < this.skinRest.length / 3; s++) {
      const k = key(this.skinRest[s * 3], this.skinRest[s * 3 + 1], this.skinRest[s * 3 + 2]);
      const list = grid.get(k);
      if (list) list.push(s); else grid.set(k, [s]);
    }

    const moving: number[] = [], links: number[] = [], weights: number[] = [];
    const n = this.rest.length / 3;
    const best = new Float64Array(NEIGHBOURS), bestId = new Int32Array(NEIGHBOURS);
    const w = new Float64Array(NEIGHBOURS);
    for (let v = 0; v < n; v++) {
      const px = this.rest[v * 3], py = this.rest[v * 3 + 1], pz = this.rest[v * 3 + 2];
      best.fill(Infinity); bestId.fill(-1);
      const ci = Math.floor(px / cell), cj = Math.floor(py / cell), ck = Math.floor(pz / cell);
      for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (let k = ck - 1; k <= ck + 1; k++) {
        const list = grid.get(`${i},${j},${k}`);
        if (!list) continue;
        for (const s of list) {
          const d = Math.hypot(this.skinRest[s * 3] - px, this.skinRest[s * 3 + 1] - py, this.skinRest[s * 3 + 2] - pz);
          if (d >= best[NEIGHBOURS - 1]) continue;
          let q = NEIGHBOURS - 1;
          while (q > 0 && best[q - 1] > d) { best[q] = best[q - 1]; bestId[q] = bestId[q - 1]; q--; }
          best[q] = d; bestId[q] = s;
        }
      }
      if (bestId[0] < 0 || best[0] >= REACH) continue;
      const t = best[0] / REACH;
      const falloff = 1 - t * t * (3 - 2 * t);
      let sum = 0;
      // +3 mm no denominador: média mais suave (sem vincos entre vértices vizinhos do pelo)
      for (let q = 0; q < NEIGHBOURS; q++) { w[q] = bestId[q] >= 0 ? 1 / (best[q] + 0.003) : 0; sum += w[q]; }
      moving.push(v);
      for (let q = 0; q < NEIGHBOURS; q++) {
        links.push(Math.max(0, bestId[q]));
        weights.push((w[q] / sum) * falloff);
      }
    }
    this.moving = Uint32Array.from(moving);
    this.links = Uint32Array.from(links);
    this.weights = Float32Array.from(weights);

    // soldagem por posição, para as normais não abrirem nas costuras de UV
    const weldMap = new Map<string, number>();
    this.weldOf = new Uint32Array(n);
    for (let v = 0; v < n; v++) {
      const k = `${this.rest[v * 3].toFixed(6)},${this.rest[v * 3 + 1].toFixed(6)},${this.rest[v * 3 + 2].toFixed(6)}`;
      let id = weldMap.get(k);
      if (id === undefined) { id = weldMap.size; weldMap.set(k, id); }
      this.weldOf[v] = id;
    }
    const movingWeld = new Uint8Array(weldMap.size);
    for (const v of this.moving) movingWeld[this.weldOf[v]] = 1;
    const idx = mesh.getIndices()!;
    const faces: number[] = [];
    for (let t = 0; t < idx.length; t += 3)
      if (movingWeld[this.weldOf[idx[t]]] || movingWeld[this.weldOf[idx[t + 1]]] || movingWeld[this.weldOf[idx[t + 2]]])
        faces.push(idx[t], idx[t + 1], idx[t + 2]);
    this.faces = Uint32Array.from(faces);
    // todas as faces em volta de um vértice que se mexe estão em `faces`: a normal dele sai completa
    this.writeNormals = Uint32Array.from({ length: n }, (_, v) => v).filter((v) => movingWeld[this.weldOf[v]]);
    this.acc = new Float32Array(weldMap.size * 3);

    mesh.markVerticesDataAsUpdatable(VertexBuffer.PositionKind, true);
    mesh.markVerticesDataAsUpdatable(VertexBuffer.NormalKind, true);
  }

  /** Copia a deformação atual da pele para o gato (chamar depois de sincronizar a pele). */
  sync(probe: Probe | null): void {
    const skin = this.skin.getVerticesData(VertexBuffer.PositionKind);
    if (!skin) return;
    const { rest, positions, skinRest, moving, links, weights } = this;
    for (let m = 0; m < moving.length; m++) {
      const o = moving[m] * 3;
      let dx = 0, dy = 0, dz = 0;
      for (let q = 0; q < NEIGHBOURS; q++) {
        const s = links[m * NEIGHBOURS + q] * 3, w = weights[m * NEIGHBOURS + q];
        dx += w * (skin[s] - skinRest[s]); dy += w * (skin[s + 1] - skinRest[s + 1]); dz += w * (skin[s + 2] - skinRest[s + 2]);
      }
      positions[o] = rest[o] + dx; positions[o + 1] = rest[o + 1] + dy; positions[o + 2] = rest[o + 2] + dz;
    }
    if (probe?.active) this.wrapFinger(probe);
    this.updateNormals();
    this.mesh.updateVerticesData(VertexBuffer.PositionKind, positions, false, false);
    this.mesh.updateVerticesData(VertexBuffer.NormalKind, this.normals, false, false);
    this.mesh.refreshBoundingInfo();
  }

  /** Empurra para fora da esfera do dedo os vértices da pelagem que ficariam dentro dela. */
  private wrapFinger(probe: Probe): void {
    const { positions, moving } = this;
    const [cx, cy, cz] = probe.center;
    const r = probe.radius + FINGER_GAP, r2 = r * r;
    for (let m = 0; m < moving.length; m++) {
      const o = moving[m] * 3;
      const dx = positions[o] - cx, dy = positions[o + 1] - cy, dz = positions[o + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r2 || d2 < 1e-14) continue;
      const k = r / Math.sqrt(d2);
      positions[o] = cx + dx * k; positions[o + 1] = cy + dy * k; positions[o + 2] = cz + dz * k;
    }
  }

  /** Normais suaves (área × normal da face, somadas por posição soldada) só onde a pele mexe. */
  private updateNormals(): void {
    const { positions: P, faces, acc, weldOf, normals } = this;
    for (let t = 0; t < faces.length; t++) { const o = weldOf[faces[t]] * 3; acc[o] = acc[o + 1] = acc[o + 2] = 0; }
    for (let t = 0; t < faces.length; t += 3) {
      const a = faces[t] * 3, b = faces[t + 1] * 3, c = faces[t + 2] * 3;
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      for (const v of [faces[t], faces[t + 1], faces[t + 2]]) {
        const o = weldOf[v] * 3;
        acc[o] += nx; acc[o + 1] += ny; acc[o + 2] += nz;
      }
    }
    for (const v of this.writeNormals) {
      const o = weldOf[v] * 3, l = Math.hypot(acc[o], acc[o + 1], acc[o + 2]) || 1;
      normals[v * 3] = acc[o] / l; normals[v * 3 + 1] = acc[o + 1] / l; normals[v * 3 + 2] = acc[o + 2] / l;
    }
  }
}
