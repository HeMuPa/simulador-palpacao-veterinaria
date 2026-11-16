import { VertexBuffer, type Mesh } from '@babylonjs/core';
import { Embedding } from '../physics/embedding';
import type { SoftBody } from '../physics/softBody';

/**
 * Tronco do gato na malha de física: cada vértice dentro (ou a um passo) do
 * volume é interpolado nos tetraedros, como os órgãos. Cabeça, patas e cauda
 * ficam na pose de bind. Normais só nas faces que se mexem, para não sujar a
 * textura da pelagem (DeformableOrgan pintaria os vértices).
 */
export class CatBody {
  readonly id = 'cat';
  readonly label = 'Gato';
  readonly embedding: Embedding;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly weldOf: Uint32Array;
  private readonly faces: Uint32Array;
  private readonly writeNormals: Uint32Array;
  private readonly acc: Float32Array;

  constructor(readonly mesh: Mesh, readonly body: SoftBody) {
    this.positions = Float32Array.from(mesh.getVerticesData(VertexBuffer.PositionKind)!);
    this.normals = Float32Array.from(mesh.getVerticesData(VertexBuffer.NormalKind)!);
    this.embedding = new Embedding(body.topo, this.positions);

    const n = this.positions.length / 3;
    const weldMap = new Map<string, number>();
    this.weldOf = new Uint32Array(n);
    for (let v = 0; v < n; v++) {
      const k = `${this.positions[v * 3].toFixed(6)},${this.positions[v * 3 + 1].toFixed(6)},${this.positions[v * 3 + 2].toFixed(6)}`;
      let id = weldMap.get(k);
      if (id === undefined) { id = weldMap.size; weldMap.set(k, id); }
      this.weldOf[v] = id;
    }
    const movingWeld = new Uint8Array(weldMap.size);
    for (let v = 0; v < n; v++) if (this.embedding.nodes[v * 4] >= 0) movingWeld[this.weldOf[v]] = 1;
    const idx = mesh.getIndices()!;
    const faces: number[] = [];
    for (let t = 0; t < idx.length; t += 3)
      if (movingWeld[this.weldOf[idx[t]]] || movingWeld[this.weldOf[idx[t + 1]]] || movingWeld[this.weldOf[idx[t + 2]]])
        faces.push(idx[t], idx[t + 1], idx[t + 2]);
    this.faces = Uint32Array.from(faces);
    this.writeNormals = Uint32Array.from({ length: n }, (_, v) => v).filter((v) => movingWeld[this.weldOf[v]]);
    this.acc = new Float32Array(weldMap.size * 3);

    mesh.markVerticesDataAsUpdatable(VertexBuffer.PositionKind, true);
    mesh.markVerticesDataAsUpdatable(VertexBuffer.NormalKind, true);
  }

  /** Incorpora a deformação atual do volume (chamar depois de advance). */
  sync(): void {
    const clip = this.body.clipEnabled
      ? { min: this.body.clipMin, max: this.body.clipMax }
      : undefined;
    this.embedding.apply(this.body.x, this.positions, clip);
    this.updateNormals();
    this.mesh.updateVerticesData(VertexBuffer.PositionKind, this.positions, false, false);
    this.mesh.updateVerticesData(VertexBuffer.NormalKind, this.normals, false, false);
    this.mesh.refreshBoundingInfo();
  }

  /** Normais suaves (área × normal da face, somadas por posição soldada) só onde o volume mexe. */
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
