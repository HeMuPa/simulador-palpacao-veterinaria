import {
  Color3, DirectionalLight, HemisphericLight, MeshBuilder, ShadowGenerator, StandardMaterial, Vector3,
  type AbstractMesh, type Scene,
} from '@babylonjs/core';

const mat = (scene: Scene, name: string, hex: string, specular = 0.05, power = 32): StandardMaterial => {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = Color3.FromHexString(hex);
  m.specularColor = new Color3(specular, specular, specular);
  m.specularPower = power;
  return m;
};

/**
 * Consultório veterinário simples: mesa de exame de inox com tapete de borracha,
 * piso vinílico, paredes claras, um armário ao fundo e luz suave com sombra.
 * `floorY` = altura das patas do gato (topo do tapete).
 */
export interface Clinic {
  shadows: ShadowGenerator;
  key: DirectionalLight;
  /** Mostra/esconde o cenário (mesa, piso, paredes, armários). As luzes ficam. */
  setVisible(on: boolean): void;
}

export function buildClinic(scene: Scene, floorY: number, casters: AbstractMesh[]): Clinic {
  const matTop = floorY;
  const matH = 0.008, topH = 0.035, tableH = 0.8;
  const topY = matTop - matH;
  const floor = topY - topH - tableH;

  const hemi = new HemisphericLight('ambiente', new Vector3(0.2, 1, 0.1), scene);
  hemi.intensity = 0.8;
  hemi.diffuse = new Color3(1, 0.98, 0.95);
  hemi.groundColor = new Color3(0.42, 0.4, 0.38);

  const key = new DirectionalLight('luz_principal', new Vector3(0.35, -1, -0.45), scene);
  key.position = new Vector3(-0.6, floorY + 1.6, 0.9);
  key.intensity = 0.85;
  key.diffuse = new Color3(1, 0.97, 0.92);

  // mesa
  const steel = mat(scene, 'inox', '#c9ced3', 0.55, 64);
  const top = MeshBuilder.CreateBox('mesa_tampo', { width: 1.0, height: topH, depth: 0.58 }, scene);
  top.position.set(0.08, topY - topH / 2, 0);
  top.material = steel;
  const lip = mat(scene, 'inox_borda', '#b4bac0', 0.5, 64);
  for (const [w, d, x, z] of [[1.0, 0.012, 0.08, 0.29], [1.0, 0.012, 0.08, -0.29], [0.012, 0.58, 0.58, 0], [0.012, 0.58, -0.42, 0]] as const) {
    const edge = MeshBuilder.CreateBox('mesa_borda', { width: w, height: 0.018, depth: d }, scene);
    edge.position.set(x, topY + 0.009 - 0.002, z);
    edge.material = lip;
  }
  const rubber = mat(scene, 'borracha', '#4e6d70', 0.02, 8);
  const pad = MeshBuilder.CreateBox('tapete', { width: 0.82, height: matH, depth: 0.44 }, scene);
  pad.position.set(0.1, matTop - matH / 2, 0);
  pad.material = rubber;
  const legMat = mat(scene, 'inox_pes', '#9aa1a8', 0.4, 48);
  for (const [x, z] of [[-0.36, -0.23], [-0.36, 0.23], [0.52, -0.23], [0.52, 0.23]]) {
    const leg = MeshBuilder.CreateCylinder('mesa_pe', { diameter: 0.04, height: tableH }, scene);
    leg.position.set(x, floor + tableH / 2, z);
    leg.material = legMat;
  }
  const shelf = MeshBuilder.CreateBox('mesa_prateleira', { width: 0.9, height: 0.015, depth: 0.5 }, scene);
  shelf.position.set(0.08, floor + 0.2, 0);
  shelf.material = steel;

  // sala
  const ground = MeshBuilder.CreateGround('piso', { width: 6, height: 6 }, scene);
  ground.position.y = floor;
  ground.material = mat(scene, 'piso', '#d6d9d2', 0.03, 16);
  const walls = mat(scene, 'parede', '#d7e8e4', 0.0, 1);
  walls.backFaceCulling = false;
  for (const [w, x, z, ry] of [[6, 0, -1.6, 0], [6, 0, 2.4, Math.PI], [4, -2.2, 0.4, Math.PI / 2], [4, 2.6, 0.4, -Math.PI / 2]] as const) {
    const wall = MeshBuilder.CreatePlane('parede', { width: w, height: 3 }, scene);
    wall.position.set(x, floor + 1.5, z);
    wall.rotation.y = ry;
    wall.material = walls;
  }
  // armário e bancada ao fundo
  const cabinet = MeshBuilder.CreateBox('armario', { width: 1.6, height: 0.9, depth: 0.55 }, scene);
  cabinet.position.set(0.2, floor + 0.45, -1.32);
  cabinet.material = mat(scene, 'armario', '#f2f1ec', 0.05, 16);
  const counter = MeshBuilder.CreateBox('bancada', { width: 1.7, height: 0.04, depth: 0.6 }, scene);
  counter.position.set(0.2, floor + 0.92, -1.3);
  counter.material = mat(scene, 'bancada', '#8fa4a6', 0.1, 32);
  const upper = MeshBuilder.CreateBox('armario_alto', { width: 1.6, height: 0.6, depth: 0.35 }, scene);
  upper.position.set(0.2, floor + 1.75, -1.42);
  upper.material = cabinet.material;

  const SCENERY = ['mesa_tampo', 'tapete', 'mesa_borda', 'mesa_pe', 'mesa_prateleira', 'piso', 'parede', 'armario', 'bancada', 'armario_alto'];
  const scenery = scene.meshes.filter((m) => SCENERY.includes(m.name));
  for (const m of scenery) m.isPickable = false;

  const shadows = new ShadowGenerator(1024, key);
  shadows.useBlurExponentialShadowMap = true;
  shadows.blurKernel = 24;
  shadows.darkness = 0.35;
  for (const c of casters) shadows.addShadowCaster(c);
  pad.receiveShadows = true;
  top.receiveShadows = true;
  ground.receiveShadows = true;
  return {
    shadows,
    key,
    setVisible: (on: boolean) => { for (const m of scenery) m.setEnabled(on); },
  };
}
