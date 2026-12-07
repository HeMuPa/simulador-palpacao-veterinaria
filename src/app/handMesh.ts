import {
  Color3, Mesh, StandardMaterial, VertexBuffer, VertexData, type Scene,
} from '@babylonjs/core';
import { HandSkin, type HandRig } from './handSkin';
import type { P3 } from './handPose';

/** Cor da mão: luva de exame de nitrilo (azul). */
export const HAND_COLOR = '#5b86d6';

/**
 * Mão desenhada com a malha (pele) deformada pelos 21 pontos já projetados na clínica.
 * (Sem camada "fantasma": a mão não entra no gato, ver handCollision.ts, e a camada
 * desenhava as faces de trás da própria mão por cima, tingindo a luva.)
 */
export class HandMesh {
  readonly mesh: Mesh;
  readonly skin: HandSkin;
  private readonly normals: Float32Array;
  private readonly rightHanded: boolean;

  constructor(scene: Scene, rig: HandRig, mirror: boolean) {
    this.skin = new HandSkin(rig, mirror);
    const name = `mao_${this.skin.hand === 'right' ? 'direita' : 'esquerda'}`;
    this.mesh = new Mesh(name, scene);
    this.normals = new Float32Array(this.skin.positions.length);
    // orientação das normais: para fora da malha em repouso (como em DeformableOrgan)
    this.rightHanded = outwardNormalsRightHanded(this.skin.positions, this.skin.indices);
    const data = new VertexData();
    data.positions = this.skin.positions;
    data.indices = this.skin.indices;
    VertexData.ComputeNormals(this.skin.positions, this.skin.indices, this.normals, { useRightHandedSystem: this.rightHanded });
    data.normals = this.normals;
    data.applyToMesh(this.mesh, true);

    const mat = new StandardMaterial(`${name}_mat`, scene);
    mat.diffuseColor = Color3.FromHexString(HAND_COLOR);
    mat.specularColor = new Color3(0.28, 0.3, 0.34); // nitrilo tem um brilho leve
    mat.specularPower = 40;
    mat.backFaceCulling = false; // a malha é aberta no antebraço
    mat.twoSidedLighting = true;
    this.mesh.material = mat;

    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true; // a malha se move inteira a cada quadro
    this.setVisible(false);
  }

  setVisible(on: boolean): void {
    this.mesh.setEnabled(on);
  }

  /**
   * points: 21 posições de mundo (m), na ordem dos landmarks; de preferência as de
   * `skin.retarget` (proporções da malha, ângulos da mão real).
   */
  update(points: readonly P3[]): void {
    this.skin.update(points);
    this.mesh.updateVerticesData(VertexBuffer.PositionKind, this.skin.positions, false, false);
    VertexData.ComputeNormals(this.skin.positions, this.skin.indices, this.normals, { useRightHandedSystem: this.rightHanded });
    this.mesh.updateVerticesData(VertexBuffer.NormalKind, this.normals, false, false);
    this.setVisible(true);
  }
}

/** true se ComputeNormals com useRightHandedSystem aponta as normais para fora da malha. */
function outwardNormalsRightHanded(pos: Float32Array, idx: Uint32Array): boolean {
  const normals = new Float32Array(pos.length);
  VertexData.ComputeNormals(pos, idx, normals, { useRightHandedSystem: true });
  let cx = 0, cy = 0, cz = 0;
  const n = pos.length / 3;
  for (let v = 0; v < n; v++) { cx += pos[v * 3]; cy += pos[v * 3 + 1]; cz += pos[v * 3 + 2]; }
  cx /= n; cy /= n; cz /= n;
  let agree = 0;
  for (let v = 0; v < n; v++)
    agree += normals[v * 3] * (pos[v * 3] - cx) + normals[v * 3 + 1] * (pos[v * 3 + 1] - cy) + normals[v * 3 + 2] * (pos[v * 3 + 2] - cz);
  return agree >= 0;
}
