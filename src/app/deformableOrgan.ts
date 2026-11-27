import { Color3, Mesh, StandardMaterial, VertexBuffer, VertexData, type Scene } from '@babylonjs/core';
import { Embedding } from '../physics/embedding';
import type { SoftBody } from '../physics/softBody';

/** Deformação (|Δl/l0|) que corresponde ao vermelho máximo do mapa de cores. */
const STRAIN_FULL_SCALE = 0.25;
const NODE_ACTIVE = [0.4, 0.85, 1] as const;
const NODE_FROZEN = [0.92, 0.48, 0.22] as const;
/** Fora da caixa de atualização: visíveis, mas fora da zona simulada. */
const NODE_OUTSIDE = [0.12, 0.22, 0.55] as const;

/**
 * Liga um corpo de física a um mesh do Babylon: a cada quadro em que a física
 * avança, atualiza posições, normais e cores (mapa de deformação) do mesh.
 */
export class DeformableOrgan {
  readonly embedding: Embedding;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly colors: Float32Array;
  private readonly indices: ArrayLike<number>;
  private readonly nodeStrain: Float32Array;
  private readonly vertexStrain: Float32Array;
  private readonly rightHanded: boolean;
  private readonly nodeCloud: Mesh;
  private readonly nodeColors: Float32Array;
  private readonly hasNodeCloud: boolean;
  private dirty = true;
  baseColor: Color3;
  showStrain = true;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly mesh: Mesh,
    readonly body: SoftBody,
    baseColor: Color3,
    scene: Scene,
    opts: { nodeCloud?: boolean } = {},
  ) {
    this.baseColor = baseColor;
    const original = mesh.getVerticesData(VertexBuffer.PositionKind)!;
    this.positions = Float32Array.from(original);
    this.indices = mesh.getIndices()!;
    this.normals = new Float32Array(this.positions.length);
    this.colors = new Float32Array((this.positions.length / 3) * 4);
    this.embedding = new Embedding(body.topo, original);
    this.nodeStrain = new Float32Array(body.n);
    this.vertexStrain = new Float32Array(this.positions.length / 3);

    // Escolhe a convenção de normais que bate com as normais do arquivo
    const fileNormals = mesh.getVerticesData(VertexBuffer.NormalKind)!;
    VertexData.ComputeNormals(this.positions, this.indices, this.normals, { useRightHandedSystem: true });
    let agree = 0;
    for (let i = 0; i < fileNormals.length; i += 3)
      agree += Math.sign(fileNormals[i] * this.normals[i] + fileNormals[i + 1] * this.normals[i + 1] + fileNormals[i + 2] * this.normals[i + 2]);
    this.rightHanded = agree >= 0;

    mesh.markVerticesDataAsUpdatable(VertexBuffer.PositionKind, true);
    mesh.markVerticesDataAsUpdatable(VertexBuffer.NormalKind, true);
    mesh.setVerticesData(VertexBuffer.ColorKind, this.colors, true, 4);
    mesh.useVertexColors = true;

    // Nós da física (para depuração/ensino), desenhados como pontos — um só por corpo
    this.hasNodeCloud = opts.nodeCloud !== false;
    this.nodeCloud = new Mesh(`${id}_nodes`, scene);
    this.nodeColors = new Float32Array(body.n * 4);
    if (this.hasNodeCloud) {
      this.paintNodeCloud();
      const cloudData = new VertexData();
      cloudData.positions = Float32Array.from(body.x);
      cloudData.indices = Uint32Array.from({ length: body.n }, (_, i) => i);
      cloudData.colors = this.nodeColors;
      cloudData.applyToMesh(this.nodeCloud, true);
      const cloudMat = new StandardMaterial(`${id}_nodes_mat`, scene);
      cloudMat.pointsCloud = true;
      cloudMat.pointSize = 4;
      cloudMat.disableLighting = true;
      cloudMat.emissiveColor = Color3.White();
      this.nodeCloud.useVertexColors = true;
      this.nodeCloud.material = cloudMat;
    }
    this.nodeCloud.isPickable = false;
    this.nodeCloud.setEnabled(false);
  }

  set showNodes(value: boolean) {
    if (!this.hasNodeCloud) return;
    this.nodeCloud.setEnabled(value);
    this.dirty = true;
  }

  /** Força a próxima chamada de sync() a atualizar o mesh. */
  invalidate(): void {
    this.dirty = true;
  }

  /** Atualiza o mesh se a física mudou desde o último quadro. */
  sync(physicsStepped: boolean): void {
    const nodesOn = this.hasNodeCloud && this.nodeCloud.isEnabled();
    if (!physicsStepped && !this.dirty && !nodesOn) return;
    if (physicsStepped || this.dirty) {
      this.dirty = false;
      const { positions, normals, colors } = this;
      const clip = this.body.clipEnabled
        ? { min: this.body.clipMin, max: this.body.clipMax }
        : undefined;
      this.embedding.apply(this.body.x, positions, clip);
      this.mesh.updateVerticesData(VertexBuffer.PositionKind, positions, false, false);
      VertexData.ComputeNormals(positions, this.indices, normals, { useRightHandedSystem: this.rightHanded });
      this.mesh.updateVerticesData(VertexBuffer.NormalKind, normals, false, false);

      const base = this.baseColor;
      if (this.showStrain) {
        this.body.nodeStrain(this.nodeStrain);
        this.embedding.interpolate(this.nodeStrain, this.vertexStrain, clip);
      }
      for (let v = 0; v < this.vertexStrain.length; v++) {
        const t = this.showStrain ? Math.min(1, Math.max(0, this.vertexStrain[v] / STRAIN_FULL_SCALE)) : 0;
        const [hr, hg, hb] = t < 0.5 ? lerp3([base.r, base.g, base.b], [1, 0.82, 0.25], t * 2) : lerp3([1, 0.82, 0.25], [0.95, 0.12, 0.08], (t - 0.5) * 2);
        colors[v * 4] = hr; colors[v * 4 + 1] = hg; colors[v * 4 + 2] = hb; colors[v * 4 + 3] = 1;
      }
      this.mesh.updateVerticesData(VertexBuffer.ColorKind, colors, false, false);
      this.mesh.refreshBoundingInfo();
    }

    if (nodesOn) {
      this.paintNodeCloud();
      this.nodeCloud.updateVerticesData(VertexBuffer.PositionKind, Float32Array.from(this.body.x), false, false);
      this.nodeCloud.updateVerticesData(VertexBuffer.ColorKind, this.nodeColors, false, false);
      this.nodeCloud.refreshBoundingInfo();
    }
  }

  private paintNodeCloud(): void {
    const { active, inBox, clipEnabled } = this.body;
    const col = this.nodeColors;
    for (let k = 0; k < this.body.n; k++) {
      const c = clipEnabled && !inBox[k] ? NODE_OUTSIDE : active[k] ? NODE_ACTIVE : NODE_FROZEN;
      col[k * 4] = c[0]; col[k * 4 + 1] = c[1]; col[k * 4 + 2] = c[2]; col[k * 4 + 3] = 1;
    }
  }
}

function lerp3(a: number[], b: number[], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
