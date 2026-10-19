import '@babylonjs/loaders/glTF';
import {
  ArcRotateCamera, Color3, Color4, DirectionalLight, Engine, HemisphericLight, ImportMeshAsync,
  Mesh, MeshBuilder, Scene, StandardMaterial, Vector3,
} from '@babylonjs/core';
import type { GridData } from './physics/gridTopology';
import { applyBladderParams, createBladder, createKidney } from './physics/organs';
import type { SoftBody } from './physics/softBody';
import { DeformableOrgan } from './app/deformableOrgan';
import { DEFORMABLE_LABELS, ORGAN_GROUPS, type ViewMode } from './app/organs';
import { Palpation } from './app/palpation';
import { loadCalibration, saveCalibration, type Calibration } from './app/calibration';
import { Panel } from './ui/panel';
import { drawForceGraph } from './ui/forceGraph';

const fmt = (v: number, d: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });

async function main(): Promise<void> {
  const canvas = document.getElementById('render') as HTMLCanvasElement;
  const engine = new Engine(canvas, true, { stencil: true }, true);
  const scene = new Scene(engine);
  // O GLB e a física usam o mesmo referencial destro (+X caudal, +Y dorsal, +Z esquerda do gato)
  scene.useRightHandedSystem = true;
  scene.clearColor = Color4.FromHexString('#12161cff');
  scene.skipPointerMovePicking = true;
  scene.useOrderIndependentTransparency = true;

  const camera = new ArcRotateCamera('camera', Math.PI / 2, Math.PI * 0.68, 0.3, Vector3.Zero(), scene);
  camera.minZ = 0.005;
  camera.lowerRadiusLimit = 0.06;
  camera.upperRadiusLimit = 1.2;
  camera.wheelDeltaPercentage = 0.02;
  camera.panningSensibility = 4000;
  camera.attachControl(canvas, true);

  const hemi = new HemisphericLight('ambiente', new Vector3(0, 1, 0), scene);
  hemi.intensity = 0.55;
  hemi.groundColor = new Color3(0.25, 0.22, 0.22);
  const head = new DirectionalLight('lanterna', new Vector3(0, -1, 0), scene);
  head.intensity = 0.75;

  const base = import.meta.env.BASE_URL;
  const [, grids] = await Promise.all([
    ImportMeshAsync(`${base}assets/cat.glb`, scene),
    fetch(`${base}assets/physics.json`).then((r) => r.json() as Promise<Record<string, GridData>>),
  ]);

  // Materiais por grupo de visualização
  const materials = new Map<string, StandardMaterial>();
  const meshesOf = new Map<string, Mesh[]>();
  for (const g of ORGAN_GROUPS) {
    const mat = new StandardMaterial(`mat_${g.id}`, scene);
    const deformable = g.meshes.some((m) => m in DEFORMABLE_LABELS);
    mat.diffuseColor = deformable ? Color3.White() : g.color; // deformáveis usam cor por vértice
    mat.specularColor = new Color3(0.12, 0.12, 0.12);
    materials.set(g.id, mat);
    const meshes = g.meshes.map((name) => scene.getMeshByName(name) as Mesh).filter(Boolean);
    meshes.forEach((m) => { m.material = mat; m.isPickable = false; });
    meshesOf.set(g.id, meshes);
  }
  const applyViewMode = (groupId: string, mode: ViewMode) => {
    const g = ORGAN_GROUPS.find((x) => x.id === groupId)!;
    materials.get(groupId)!.alpha = mode === 'translucido' ? g.alpha : 1;
    for (const m of meshesOf.get(groupId)!) m.setEnabled(mode !== 'oculto');
  };
  ORGAN_GROUPS.forEach((g) => applyViewMode(g.id, g.mode));

  // Física + ligação com os meshes
  let cal: Calibration = loadCalibration();
  const bodies: Record<string, SoftBody> = {
    kidney_right: createKidney(grids.kidney_right, cal.kidney),
    kidney_left: createKidney(grids.kidney_left, cal.kidney),
    bladder: createBladder(grids.bladder, cal.bladder),
  };
  const organs = Object.entries(bodies).map(([id, body]) => {
    const group = ORGAN_GROUPS.find((g) => g.meshes.includes(id))!;
    const mesh = scene.getMeshByName(id) as Mesh;
    mesh.isPickable = true;
    return new DeformableOrgan(id, DEFORMABLE_LABELS[id], mesh, body, group.color, scene);
  });

  // Câmera centrada entre rins e bexiga
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const o of organs) {
    const bb = o.mesh.getBoundingInfo().boundingBox;
    lo.minimizeInPlace(bb.minimumWorld); hi.maximizeInPlace(bb.maximumWorld);
  }
  camera.target = lo.add(hi).scale(0.5);

  const urethraPlane = createUrethraPlane(scene, bodies.bladder, cal.bladder.urethraY);

  const palpation = new Palpation(scene, organs);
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
      const touched = palpation.active?.id;
      if ((changed === 'kidney' && touched?.startsWith('kidney')) || (changed === 'bladder' && touched === 'bladder')) palpation.cancel();
      if (changed === 'kidney') { bodies.kidney_right.setParams(cal.kidney); bodies.kidney_left.setParams(cal.kidney); }
      if (changed === 'bladder') {
        applyBladderParams(bodies.bladder, cal.bladder);
        urethraPlane.position.y = cal.bladder.urethraY;
      }
      if (changed === 'probe') applyProbe();
      organs.forEach((o) => o.invalidate());
      saveCalibration(cal);
    },
    onResetOrgans: () => organs.forEach((o) => { o.body.reset(); o.invalidate(); }),
  });

  // HUD
  const hudOrgan = document.getElementById('hud-organ')!;
  const hudForce = document.getElementById('hud-force-value')!;
  const hudBar = document.getElementById('hud-bar-fill')!;
  const hudDepth = document.getElementById('hud-depth')!;
  const totalNodes = organs.reduce((s, o) => s + o.body.n, 0);
  const totalSprings = organs.reduce((s, o) => s + o.body.topo.springA.length, 0);
  let lastStats = 0;

  engine.runRenderLoop(() => {
    const dt = Math.min(engine.getDeltaTime() / 1000, 1 / 30);
    head.direction.copyFrom(camera.getForwardRay().direction);

    palpation.update(dt);
    let substeps = 0;
    for (const o of organs) {
      const steps = o.body.advance(dt);
      substeps = Math.max(substeps, steps);
      o.sync(steps > 0);
    }
    palpation.afterPhysics(dt);

    const target = palpation.active ?? palpation.hovered;
    hudOrgan.textContent = palpation.active ? `Palpando: ${palpation.active.label}` : target ? target.label : 'Passe o mouse sobre um rim ou a bexiga';
    hudOrgan.classList.toggle('active', !!palpation.active);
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
function createUrethraPlane(scene: Scene, bladder: SoftBody, y: number): Mesh {
  const rest = bladder.xRest;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let k = 0; k < bladder.n; k++) {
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
