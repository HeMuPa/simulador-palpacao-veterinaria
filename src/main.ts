import '@babylonjs/loaders/glTF';
import {
  ArcRotateCamera, Color3, Color4, DirectionalLight, Engine, ImportMeshAsync,
  Mesh, MeshBuilder, Scene, StandardMaterial, Vector3, type PBRMaterial, type Texture,
} from '@babylonjs/core';
import { REGION, type GridData } from './physics/gridTopology';
import { applyBladderParams, applyKidneyParams, createAbdomen } from './physics/organs';
import type { SoftBody } from './physics/softBody';
import { DeformableOrgan } from './app/deformableOrgan';
import { CatBody } from './app/catBody';
import { buildClinic } from './app/clinic';
import { DEFORMABLE_LABELS, ORGAN_GROUPS, type ViewMode } from './app/organs';
import { Palpation } from './app/palpation';
import { loadCalibration, materialsOf, saveCalibration, type Calibration } from './app/calibration';
import { Panel } from './ui/panel';
import { drawForceGraph } from './ui/forceGraph';

const fmt = (v: number, d: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });

/** O GLB do gato vem com material PBR; sem mapa de ambiente ele fica escuro, então vira Standard. */
function toStandard(src: PBRMaterial, name: string, scene: Scene, specular: number): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseTexture = src.albedoTexture as Texture | null;
  if (src.bumpTexture) m.bumpTexture = src.bumpTexture;
  m.specularColor = new Color3(specular, specular, specular);
  m.specularPower = 24;
  return m;
}

async function main(): Promise<void> {
  const canvas = document.getElementById('render') as HTMLCanvasElement;
  const engine = new Engine(canvas, true, { stencil: true }, true);
  const scene = new Scene(engine);
  // O GLB e a física usam o mesmo referencial destro (+X caudal, +Y dorsal, +Z esquerda do gato)
  scene.useRightHandedSystem = true;
  scene.clearColor = Color4.FromHexString('#cfe0dcff');
  scene.skipPointerMovePicking = true;
  scene.useOrderIndependentTransparency = true;

  // vista de três quartos, de cima; não desce abaixo do tampo da mesa do consultório
  const camera = new ArcRotateCamera('camera', Math.PI / 2 + 0.45, 1.18, 0.9, Vector3.Zero(), scene);
  camera.minZ = 0.005;
  camera.lowerRadiusLimit = 0.06;
  camera.upperRadiusLimit = 2.2;
  camera.upperBetaLimit = 1.72;
  camera.wheelDeltaPercentage = 0.02;
  camera.panningSensibility = 4000;
  camera.attachControl(canvas, true);

  // luz que acompanha a câmera (complementa as luzes do consultório, que vêm de cima)
  const head = new DirectionalLight('lanterna', new Vector3(0, -1, 0), scene);
  head.intensity = 0.3;

  const base = import.meta.env.BASE_URL;
  const [, , grid] = await Promise.all([
    ImportMeshAsync(`${base}assets/cat.glb`, scene),
    ImportMeshAsync(`${base}assets/cat-body.glb`, scene),
    fetch(`${base}assets/physics.json`).then((r) => r.json() as Promise<GridData>),
  ]);

  // Materiais por grupo de visualização
  // Gato (só visual): encapa a pele do modelo de órgãos e acompanha a deformação dela
  const catMesh = scene.getMeshByName('cat_body') as Mesh;
  const catEyes = scene.getMeshByName('cat_eyes') as Mesh;
  const furMat = toStandard(catMesh.material as PBRMaterial, 'pelagem', scene, 0.06);
  const eyeMat = toStandard(catEyes.material as PBRMaterial, 'olhos', scene, 0.9);
  eyeMat.specularPower = 96;
  catMesh.material = furMat;
  catEyes.material = eyeMat;
  catMesh.isPickable = catEyes.isPickable = false; // o dedo continua apertando a pele
  // consultório: o tapete da mesa fica na altura das patas
  buildClinic(scene, catMesh.getBoundingInfo().boundingBox.minimumWorld.y, [catMesh, catEyes]);

  const materials = new Map<string, StandardMaterial[]>();
  const meshesOf = new Map<string, Mesh[]>();
  for (const g of ORGAN_GROUPS) {
    if (g.id === 'cat') {
      materials.set(g.id, [furMat, eyeMat]);
      meshesOf.set(g.id, [catMesh, catEyes]);
      continue;
    }
    const mat = new StandardMaterial(`mat_${g.id}`, scene);
    const deformable = g.meshes.some((m) => m in DEFORMABLE_LABELS);
    mat.diffuseColor = deformable ? Color3.White() : g.color; // deformáveis usam cor por vértice
    mat.specularColor = new Color3(0.12, 0.12, 0.12);
    materials.set(g.id, [mat]);
    const meshes = g.meshes.map((name) => scene.getMeshByName(name) as Mesh).filter(Boolean);
    meshes.forEach((m) => { m.material = mat; m.isPickable = false; });
    meshesOf.set(g.id, meshes);
  }
  const applyViewMode = (groupId: string, mode: ViewMode) => {
    const g = ORGAN_GROUPS.find((x) => x.id === groupId)!;
    for (const mat of materials.get(groupId)!) mat.alpha = mode === 'translucido' ? g.alpha : 1;
    for (const m of meshesOf.get(groupId)!) {
      // oculta, a pele continua habilitada (e clicável): só fica invisível dentro do gato
      if (groupId === 'skin') m.visibility = mode === 'oculto' ? 0 : 1;
      else m.setEnabled(mode !== 'oculto');
    }
  };
  ORGAN_GROUPS.forEach((g) => applyViewMode(g.id, g.mode));

  // Física + ligação com os meshes: um corpo, a pele é o alvo do dedo
  let cal: Calibration = loadCalibration();
  const body = createAbdomen(grid, materialsOf(cal));
  const deformableIds = ['kidney_right', 'kidney_left', 'bladder', 'skin'] as const;
  const organs = deformableIds.map((id) => {
    const group = ORGAN_GROUPS.find((g) => g.meshes.includes(id))!;
    const mesh = scene.getMeshByName(id) as Mesh;
    mesh.isPickable = id === 'skin';
    return new DeformableOrgan(id, DEFORMABLE_LABELS[id], mesh, body, group.color, scene, {
      nodeCloud: id === 'skin',
    });
  });
  const skinOrgan = organs.find((o) => o.id === 'skin')!;
  const cat = new CatBody(catMesh, skinOrgan.mesh);

  // Câmera centrada entre rins e bexiga (a pele cobre o gato inteiro)
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const o of organs) {
    if (o.id === 'skin') continue;
    const bb = o.mesh.getBoundingInfo().boundingBox;
    lo.minimizeInPlace(bb.minimumWorld); hi.maximizeInPlace(bb.maximumWorld);
  }
  camera.target = lo.add(hi).scale(0.5);

  const urethraPlane = createUrethraPlane(scene, body, cal.bladder.urethraY);

  const palpation = new Palpation(scene, [skinOrgan]);
  const applyProbe = () => {
    palpation.radius = cal.probe.radiusMm / 1000;
    palpation.maxDepth = cal.probe.maxDepthMm / 1000;
  };
  applyProbe();

  const panel = new Panel(document.getElementById('panel')!, ORGAN_GROUPS, cal, {
    onViewMode: applyViewMode,
    onToggle: (name, value) => {
      if (name === 'oit') scene.useOrderIndependentTransparency = value;
      if (name === 'strain') organs.forEach((o) => { o.showStrain = value; o.invalidate(); });
      if (name === 'nodes') organs.forEach((o) => { o.showNodes = value; });
    },
    onCalibration: (next, changed) => {
      cal = next;
      if (changed === 'kidney') applyKidneyParams(body, cal.kidney);
      if (changed === 'bladder') {
        applyBladderParams(body, cal.bladder);
        urethraPlane.position.y = cal.bladder.urethraY;
      }
      if (changed === 'fill') body.setRegionParams('fill', cal.fill);
      if (changed === 'skin') body.setRegionParams('skin', cal.skin);
      if (changed === 'probe') { palpation.cancel(); applyProbe(); }
      organs.forEach((o) => o.invalidate());
      saveCalibration(cal);
    },
    onResetOrgans: () => { body.reset(); organs.forEach((o) => o.invalidate()); },
  });

  // HUD
  const hudOrgan = document.getElementById('hud-organ')!;
  const hudForce = document.getElementById('hud-force-value')!;
  const hudBar = document.getElementById('hud-bar-fill')!;
  const hudDepth = document.getElementById('hud-depth')!;
  const totalNodes = body.n;
  const totalSprings = body.topo.springA.length;
  let lastStats = 0;

  engine.runRenderLoop(() => {
    const dt = Math.min(engine.getDeltaTime() / 1000, 1 / 30);
    head.direction.copyFrom(camera.getForwardRay().direction);

    palpation.update(dt);
    const substeps = body.advance(dt);
    const stepped = substeps > 0;
    for (const o of organs) o.sync(stepped);
    if (stepped) cat.sync(body.probe);
    palpation.afterPhysics(dt);

    const target = palpation.active ?? palpation.hovered;
    hudOrgan.textContent = palpation.mode === 'pressing' && palpation.active
      ? `Palpando: ${palpation.active.label}`
      : palpation.mode === 'aiming' && palpation.active
        ? `Direção: ${palpation.active.label}`
        : target ? target.label : 'Passe o mouse sobre o abdômen';
    hudOrgan.classList.toggle('active', palpation.mode !== 'idle');
    hudForce.textContent = fmt(palpation.force, 2);
    hudBar.style.width = `${Math.min(100, (palpation.force / 4) * 100)}%`;
    hudDepth.textContent = `Profundidade: ${fmt(palpation.depth * 1000, 1)} mm`;
    drawForceGraph(panel.graph, palpation.current, palpation.previous, cal.probe.maxDepthMm);

    const now = performance.now();
    if (now - lastStats > 500) {
      lastStats = now;
      panel.stats.textContent = `Física: ${totalNodes} nós, ${totalSprings} molas · ${substeps} subpassos/quadro · ${engine.getFps().toFixed(0)} fps`;
    }
    scene.render();
  });

  window.addEventListener('resize', () => engine.resize());
  document.getElementById('loading')!.classList.add('hidden');
}

/**
 * Plano horizontal no corte da uretra. Física e GLB compartilham o mesmo
 * referencial (+Y dorsal), então o plano fica em y = urethraY, um pouco maior
 * que a bexiga em X/Z para o corte aparecer ao lado do órgão.
 */
function createUrethraPlane(scene: Scene, body: SoftBody, y: number): Mesh {
  const rest = body.xRest;
  const region = body.topo.nodeRegion;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let k = 0; k < body.n; k++) {
    if (region[k] !== REGION.bladder) continue;
    const x = rest[k * 3], z = rest[k * 3 + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const margin = 1.2;
  const plane = MeshBuilder.CreatePlane('corte-uretra', {
    width: (maxX - minX) * margin,
    height: (maxZ - minZ) * margin,
    sideOrientation: Mesh.DOUBLESIDE,
  }, scene);
  plane.rotation.x = Math.PI / 2;
  plane.position.set((minX + maxX) / 2, y, (minZ + maxZ) / 2);
  plane.isPickable = false;
  const mat = new StandardMaterial('corte-uretra-mat', scene);
  mat.diffuseColor = new Color3(0.35, 0.7, 0.95);
  mat.emissiveColor = new Color3(0.15, 0.4, 0.65);
  mat.specularColor = Color3.Black();
  mat.alpha = 0.35;
  mat.backFaceCulling = false;
  plane.material = mat;
  return plane;
}

main().catch((err) => {
  console.error(err);
  const loading = document.getElementById('loading');
  if (loading) loading.textContent = `Erro ao carregar: ${err instanceof Error ? err.message : err}`;
});
