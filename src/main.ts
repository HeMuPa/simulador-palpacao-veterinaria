import '@babylonjs/loaders/glTF';
import {
  ArcRotateCamera, Axis, Color3, Color4, DirectionalLight, DynamicTexture, Engine, FresnelParameters, ImportMeshAsync,
  LinesMesh, Matrix, Mesh, MeshBuilder, Ray, Scene, StandardMaterial, Texture, Vector3, type PBRMaterial,
} from '@babylonjs/core';
import { REGION, type GridData } from './physics/gridTopology';
import { applyBladderParams, applyKidneyParams, createAbdomen } from './physics/organs';
import type { SoftBody } from './physics/softBody';
import { DeformableOrgan } from './app/deformableOrgan';
import { CatBody } from './app/catBody';
import { buildClinic } from './app/clinic';
import { DEFORMABLE_LABELS, ORGAN_GROUPS, type ViewMode } from './app/organs';
import { Palpation } from './app/palpation';
import { fingertipDelta, HandTracker } from './app/handTracker';
import { HandDebugView } from './ui/handDebug';
import { HandMesh } from './app/handMesh';
import type { HandRig } from './app/handSkin';
import { pinTip, placeHandViewLocked, TIP, type P3 } from './app/handPlace';
import {
  boxMinMax, loadCalibration, materialsOf, resolveUpdateBox, restAabb, saveCalibration,
  type Calibration, type UpdateBox,
} from './app/calibration';
import { Panel } from './ui/panel';
import { Shell } from './ui/shell';
import { Tutorial } from './ui/tutorial';
import { TILT_WARN_DEG, measureHand } from './app/handFraming';

/** Metros no plano da vista para um deslocamento de 1 quadro (ganho 1). */
const HAND_XY_SCALE = 0.14;
/** Metros ao longo da vista para ρ − 1 = 1 (mão ~2× maior no quadro, ganho 1). */
const HAND_Z_SCALE = 0.28;
/**
 * Folga além do raio visual no Recentrar (m). 0: a bolinha fica encostada na pele, e é
 * isso que o Recentrar significa para quem usa ("aqui o dedo encosta no gato"). Como o
 * raio de contato da física é menor que o visual, sobram uns milímetros antes de a pele
 * começar a afundar, o que absorve o tremor da mão parada.
 */
const HAND_REST_GAP = 0;
/** Se o raio da câmera não acertar o gato, recua este tanto a partir do alvo (m). */
const HAND_REST_FALLBACK = 0.16;
/** Escala da luva desenhada (1 = tamanho real dos worldLandmarks). */
const HAND_SCALE = 0.7;

/**
 * Xadrez regular no espaço de UV do corpo. A densidade da malha é quase uniforme
 * (~3 cm por casa), então o esticamento aparece quando a superfície deforma.
 */
function checkerTexture(scene: Scene): DynamicTexture {
  const cells = 48;
  const px = 8;
  const size = cells * px;
  const tex = new DynamicTexture('xadrez', size, scene, true);
  const ctx = tex.getContext();
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#f4f4f2' : '#4e4e4c';
      ctx.fillRect(x * px, y * px, px, px);
    }
  }
  tex.update();
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  return tex;
}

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
  const CLINIC_BACKGROUND = Color4.FromHexString('#cfe0dcff');
  const PLAIN_BACKGROUND = new Color4(0.05, 0.06, 0.08, 1);
  scene.clearColor = CLINIC_BACKGROUND.clone();
  scene.skipPointerMovePicking = true;
  scene.useOrderIndependentTransparency = true;

  // vista de três quartos, de cima. Com o consultório, não desce abaixo do tampo da mesa;
  // sem ele, gira livre até olhar o gato por baixo.
  const CLINIC_BETA_LIMIT = 1.72;
  const FREE_BETA_LIMIT = Math.PI - 0.01;
  const camera = new ArcRotateCamera('camera', Math.PI / 2 + 0.45, 1.18, 0.9, Vector3.Zero(), scene);
  camera.minZ = 0.005;
  camera.lowerRadiusLimit = 0.06;
  camera.upperRadiusLimit = 2.2;
  camera.upperBetaLimit = CLINIC_BETA_LIMIT;
  camera.wheelDeltaPercentage = 0.02;
  camera.panningSensibility = 4000;
  camera.attachControl(canvas, true);

  const head = new DirectionalLight('lanterna', new Vector3(0, -1, 0), scene);
  head.intensity = 0.3;

  const base = import.meta.env.BASE_URL;
  const [, , grid, handRig] = await Promise.all([
    ImportMeshAsync(`${base}assets/cat.glb`, scene),
    ImportMeshAsync(`${base}assets/cat-body.glb`, scene),
    fetch(`${base}assets/physics.json`).then((r) => r.json() as Promise<GridData>),
    fetch(`${base}assets/hand.json`).then((r) => r.json() as Promise<HandRig>),
  ]);

  const catMesh = scene.getMeshByName('cat_body') as Mesh;
  const catEyes = scene.getMeshByName('cat_eyes') as Mesh;
  const furSrc = catMesh.material as PBRMaterial;
  const furAlbedo = furSrc.albedoTexture as Texture | null;
  const furBump = furSrc.bumpTexture;
  const checker = checkerTexture(scene);
  // Pelagem por padrão; o xadrez (para ver o esticamento da malha) é opção de depuração.
  const furMat = new StandardMaterial('pelagem', scene);
  furMat.diffuseColor = Color3.White();
  const applyFur = (on: boolean) => {
    furMat.diffuseTexture = on ? furAlbedo : checker;
    furMat.bumpTexture = on ? furBump : null;
    const spec = on ? 0.06 : 0.08;
    furMat.specularColor = new Color3(spec, spec, spec);
    furMat.specularPower = on ? 24 : 32;
  };
  applyFur(true);
  const eyeMat = toStandard(catEyes.material as PBRMaterial, 'olhos', scene, 0.9);
  eyeMat.specularPower = 96;
  catMesh.material = furMat;
  catEyes.material = eyeMat;
  catEyes.isPickable = false;
  const clinic = buildClinic(scene, catMesh.getBoundingInfo().boundingBox.minimumWorld.y, [catMesh, catEyes]);
  catMesh.receiveShadows = true;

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
    mat.diffuseColor = deformable ? Color3.White() : g.color;
    mat.specularColor = new Color3(0.12, 0.12, 0.12);
    materials.set(g.id, [mat]);
    const meshes = g.meshes.map((name) => scene.getMeshByName(name) as Mesh).filter(Boolean);
    meshes.forEach((m) => { m.material = mat; m.isPickable = false; });
    meshesOf.set(g.id, meshes);
  }
  // Raio-X: o gato vira um vidro azulado (transparência uniforme baixa) com o contorno
  // realçado (fresnel no emissivo), sem textura: os rins e a bexiga aparecem com as cores
  // reais por dentro. Opacidade por ângulo (opacityFresnel) e mistura aditiva foram
  // testadas e não servem: com a transparência correta (OIT) o gato fica opaco ou preto,
  // e o aditivo some contra o fundo claro do consultório.
  const xrayMat = new StandardMaterial('raio_x', scene);
  xrayMat.diffuseColor = new Color3(0.35, 0.55, 0.8);
  xrayMat.specularColor = Color3.Black();
  xrayMat.emissiveColor = Color3.Black();
  xrayMat.alpha = 0.2;
  const rim = new FresnelParameters();
  rim.bias = 0; rim.power = 2.6; rim.leftColor = new Color3(0.6, 0.82, 1); rim.rightColor = Color3.Black();
  xrayMat.emissiveFresnelParameters = rim;
  xrayMat.disableDepthWrite = true;
  xrayMat.backFaceCulling = true;

  const applyViewMode = (groupId: string, mode: ViewMode) => {
    const g = ORGAN_GROUPS.find((x) => x.id === groupId)!;
    if (groupId === 'cat') {
      catMesh.setEnabled(mode !== 'oculto');
      catEyes.setEnabled(mode === 'opaco');
      catMesh.material = mode === 'translucido' ? xrayMat : furMat;
      return;
    }
    for (const mat of materials.get(groupId)!) mat.alpha = mode === 'translucido' ? g.alpha : 1;
    for (const m of meshesOf.get(groupId)!) {
      if (groupId === 'skin') m.visibility = mode === 'oculto' ? 0 : 1;
      else m.setEnabled(mode !== 'oculto');
    }
  };
  ORGAN_GROUPS.forEach((g) => applyViewMode(g.id, g.mode));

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
  const cat = new CatBody(catMesh, body);
  catMesh.isPickable = true;

  // Câmera centrada entre rins e bexiga (a pele cobre o gato inteiro)
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const o of organs) {
    if (o.id === 'skin') continue;
    const bb = o.mesh.getBoundingInfo().boundingBox;
    lo.minimizeInPlace(bb.minimumWorld); hi.maximizeInPlace(bb.maximumWorld);
  }
  camera.target = lo.add(hi).scale(0.5);

  const urethraPlane = createUrethraPlane(scene, body, cal.bladder.urethraY);

  const aabb = restAabb(body.xRest, body.n);
  cal.bounds = resolveUpdateBox(cal.bounds, aabb.lo, aabb.hi);
  const clipGizmo = createClipGizmo(scene);
  const applyBounds = (box: UpdateBox) => {
    const { min, max } = boxMinMax(box);
    body.setClipBox(min, max);
    layoutClipGizmo(clipGizmo, min, max);
  };
  applyBounds(cal.bounds);
  setClipGizmoEnabled(clipGizmo, false);

  const palpation = new Palpation(scene, body, catMesh);
  clinic.shadows.transparencyShadow = true;
  clinic.shadows.addShadowCaster(palpation.probeMesh);

  const video = document.getElementById('hand-video') as HTMLVideoElement;
  const overlay = document.getElementById('hand-overlay') as HTMLCanvasElement;
  const tracker = new HandTracker(video);
  const applyProbe = () => {
    palpation.radius = cal.probe.radiusMm / 1000;
    body.activationRadius = (cal.probe.activationRadiusMm ?? 40) / 1000;
    body.activationHeight = (cal.probe.activationHeightMm ?? 50) / 1000;
    tracker.setFilterParams(
      cal.probe.minCutoff, cal.probe.beta, cal.probe.dCutoff,
      cal.probe.handMinCutoff, cal.probe.handBeta, cal.probe.handDCutoff,
      cal.probe.yawMinCutoff, cal.probe.yawBeta, cal.probe.yawDCutoff,
    );
  };
  applyProbe();
  const handDebug = new HandDebugView(video, overlay);
  const handRight = new Vector3();
  const handUp = new Vector3();
  const handForward = new Vector3();
  const handWorld = new Vector3();
  const restRay = new Ray(Vector3.Zero(), Vector3.Forward());
  const handMeshes = {
    right: new HandMesh(scene, handRig, handRig.hand !== 'right'),
    left: new HandMesh(scene, handRig, handRig.hand !== 'left'),
  };
  for (const h of Object.values(handMeshes)) clinic.shadows.addShadowCaster(h.mesh);
  const hideHands = () => { handMeshes.right.setVisible(false); handMeshes.left.setVisible(false); };
  const placed: P3[] = [];
  const fitted: P3[] = [];

  const cameraBasis = () => {
    handForward.copyFrom(camera.getForwardRay().direction);
    if (handForward.lengthSquared() < 1e-12) handForward.set(0, 0, 1);
    else handForward.normalize();
    Vector3.CrossToRef(handForward, camera.upVector, handRight);
    if (handRight.lengthSquared() < 1e-12) Vector3.CrossToRef(handForward, Axis.Y, handRight);
    handRight.normalize();
    Vector3.CrossToRef(handRight, handForward, handUp);
    handUp.normalize();
  };

  /** Centro do dedo logo fora da pele, na direção da câmera (em `out`). */
  const restInFrontOfCat = (out: Vector3 = handWorld) => {
    cameraBasis();
    const visR = Math.max(palpation.radius, 0.012);
    restRay.origin.copyFrom(camera.globalPosition);
    restRay.direction.copyFrom(handForward);
    restRay.length = Vector3.Distance(camera.globalPosition, camera.target) + 0.3;
    const hit = scene.pickWithRay(restRay, (m) => m === catMesh);
    if (hit?.hit && hit.pickedPoint) {
      out.copyFrom(hit.pickedPoint);
      out.addInPlace(handForward.scale(-(visR + HAND_REST_GAP)));
    } else {
      out.copyFrom(camera.target);
      out.addInPlace(handForward.scale(-HAND_REST_FALLBACK));
    }
  };

  const mapHand = (gain: number) => {
    const tip = tracker.fingertip, origin = tracker.origin;
    if (!tip || !origin) {
      hideHands();
      return;
    }
    restInFrontOfCat();
    const d = fingertipDelta(tip, origin, gain);
    // durante a medição do alcance (tutorial) aproximar a mão não afunda o dedo
    d.z *= cal.probe.depthGain ?? 1;
    handWorld.addInPlace(handRight.scale(d.x * HAND_XY_SCALE));
    handWorld.addInPlace(handUp.scale(d.y * HAND_XY_SCALE));
    handWorld.addInPlace(handForward.scale(d.z * HAND_Z_SCALE));
    const shape = tracker.shape, side = tracker.side;
    if (!shape || !side) {
      hideHands();
      return;
    }
    placeHandViewLocked(
      shape,
      tracker.landmarks,
      handWorld,
      { R: handRight, U: handUp, F: handForward },
      HAND_SCALE,
      side,
      placed,
      tracker.yRot,
    );
    const mesh = handMeshes[side];
    mesh.skin.retarget(placed, fitted);
    // retarget usa os comprimentos da malha: a ponta do indicador sairia do dedo virtual
    pinTip(fitted, handWorld, TIP);
    mesh.update(fitted);
    handMeshes[side === 'right' ? 'left' : 'right'].setVisible(false);
  };

  restInFrontOfCat();
  palpation.setHandTarget(handWorld, handForward, false);

  let panel!: Panel;
  // moldura em volta da cena: o que ver, situação da mão, primeiros passos, retorno, câmera
  const shell = new Shell({
    onViewPreset: (id) => panel.applyViewPreset(id),
    onRecenter: () => {
      if (!tracker.recenter()) return false;
      mapHand(cal.probe.gain ?? 1);
      palpation.setHandTarget(handWorld, handForward, true);
      tutorial.notify('recentrar');
      return true;
    },
    onRetryCamera: () => { void tracker.start(); },
    onStartTutorial: () => tutorial.start(),
  });
  panel = new Panel(document.getElementById('panel')!, ORGAN_GROUPS, cal, {
    onViewMode: applyViewMode,
    onViewPresetChanged: (id) => shell.setViewPreset(id),
    onClose: () => shell.setSettingsOpen(false),
    onToggle: (name, value) => {
      if (name === 'oit') scene.useOrderIndependentTransparency = value;
      if (name === 'strain') organs.forEach((o) => { o.showStrain = value; o.invalidate(); });
      if (name === 'nodes') organs.forEach((o) => { o.showNodes = value; });
      if (name === 'clipPlanes') setClipGizmoEnabled(clipGizmo, value);
      if (name === 'checker') applyFur(!value);
      if (name === 'clinic') {
        clinic.setVisible(value);
        scene.clearColor = (value ? CLINIC_BACKGROUND : PLAIN_BACKGROUND).clone();
        camera.upperBetaLimit = value ? CLINIC_BETA_LIMIT : FREE_BETA_LIMIT;
        if (camera.beta > camera.upperBetaLimit) camera.beta = camera.upperBetaLimit; // volta para cima da mesa
      }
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
      if (changed === 'probe') applyProbe();
      if (changed === 'bounds' && cal.bounds) applyBounds(cal.bounds);
      organs.forEach((o) => o.invalidate());
      cat.sync();
      saveCalibration(cal);
    },
    onResetOrgans: () => { body.reset(); organs.forEach((o) => o.invalidate()); cat.sync(); },
  }, aabb);

  // tutorial guiado
  const targetWorld = new Vector3();
  const tutorial = new Tutorial({
    screenOf: (dx, dy) => {
      restInFrontOfCat(targetWorld);
      const g = cal.probe.gain ?? 1;
      targetWorld.addInPlace(handRight.scale(dx * HAND_XY_SCALE * g));
      targetWorld.addInPlace(handUp.scale(dy * HAND_XY_SCALE * g));
      const w = engine.getRenderWidth(), h = engine.getRenderHeight();
      const p = Vector3.Project(targetWorld, Matrix.IdentityReadOnly, scene.getTransformMatrix(), camera.viewport.toGlobal(w, h));
      if (p.z < 0 || p.z > 1) return null;
      const k = canvas.clientWidth / w;
      return { x: p.x * k, y: p.y * k };
    },
  });

  /** Leituras seguidas com a palma inclinada demais (aviso no indicador da mão). */
  let tiltStreak = 0;
  /** Força no rim mais apertado (N), suavizada: o passo "Encontre um rim" do tutorial. */
  const KIDNEY_SMOOTH = 0.06;
  let kidneyForce = 0;

  void tracker.start();

  const totalNodes = body.n;
  const totalSprings = body.topo.springA.length;
  let lastStats = 0;

  engine.runRenderLoop(() => {
    try {
      const dt = Math.min(engine.getDeltaTime() / 1000, 1 / 30);
      head.direction.copyFrom(camera.getForwardRay().direction);

      tracker.detect();
      if (tracker.fingertip) {
        if (!tracker.origin) tracker.recenter();
        mapHand(cal.probe.gain ?? 1);
        palpation.setHandTarget(handWorld, handForward, true);
      } else {
        hideHands();
        restInFrontOfCat();
        palpation.setHandTarget(handWorld, handForward, false);
      }
      if (shell.cameraVisible) handDebug.draw(tracker.landmarks);

      palpation.update(dt);
      const substeps = body.advance(dt);
      const stepped = substeps > 0;
      for (const o of organs) o.sync(stepped);
      if (stepped) cat.sync();
      palpation.afterPhysics(dt);

      if (shell.setupVisible) shell.drawSetup(video, tracker.landmarks, tracker.shape);
      if (tutorial.active) {
        const k = Math.max(body.organForce[REGION.kidney_left], body.organForce[REGION.kidney_right]);
        kidneyForce += (k - kidneyForce) * (1 - Math.exp(-dt / KIDNEY_SMOOTH));
        const tip = tracker.fingertip, origin = tracker.origin;
        tutorial.update({
          handVisible: !!tip,
          dx: tip && origin ? origin.x - tip.x : 0,
          dy: tip && origin ? origin.y - tip.y : 0,
          contacting: palpation.contacting,
          cameraAlpha: camera.alpha,
          cameraBeta: camera.beta,
          cameraRadius: camera.radius,
          view: shell.view,
          kidneyForceN: kidneyForce,
        }, dt);
      }

      const now = performance.now();
      if (now - lastStats > 250) {
        lastStats = now;
        panel.stats.textContent = `Física: ${body.activeCount}/${totalNodes} nós, ${totalSprings} molas · ${substeps} subpassos/quadro · ${engine.getFps().toFixed(0)} fps`;
        // palma muito inclinada encolhe na imagem e o simulador leria como "afastou": avisa
        // (só depois de duas leituras seguidas, para um tremor não piscar o aviso)
        const tilt = tracker.phase === 'mao'
          ? measureHand(tracker.landmarks, video.videoWidth / video.videoHeight, tracker.shape)?.tiltDeg ?? null
          : null;
        tiltStreak = tilt !== null && tilt > TILT_WARN_DEG ? tiltStreak + 1 : 0;
        const tilted = tiltStreak >= 2;
        shell.setHand(tracker.phase, tilted ? 'Deixe a mão de frente para a câmera' : tracker.describe(), tracker.errorDetail, tilted);
      }
      scene.render();
    } catch (err) {
      panel.stats.textContent = `Erro no quadro: ${err instanceof Error ? err.message : err}`;
    }
  });

  window.addEventListener('resize', () => engine.resize());
  // só em desenvolvimento: acesso pelo console / testes automatizados
  if (import.meta.env.DEV) Object.assign(window, { __app: { scene, shell, panel, xrayMat, tutorial } });
  document.getElementById('loading')!.classList.add('hidden');
  import.meta.hot?.dispose(() => engine.dispose());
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
  plane.material = translucentPlaneMat('corte-uretra-mat', scene, new Color3(0.35, 0.7, 0.95));
  return plane;
}

type ClipFace = 'minX' | 'maxX' | 'minY' | 'maxY' | 'minZ' | 'maxZ';

const CLIP_FACE_COLOR: Record<ClipFace, Color3> = {
  minX: new Color3(0.85, 0.28, 0.28),
  maxX: new Color3(1.00, 0.48, 0.48),
  minY: new Color3(0.28, 0.72, 0.42),
  maxY: new Color3(0.45, 0.92, 0.58),
  minZ: new Color3(0.32, 0.52, 0.92),
  maxZ: new Color3(0.50, 0.68, 1.00),
};

interface ClipGizmo {
  faces: Mesh[];
  edges: LinesMesh;
}

/**
 * Seis placas translúcidas + arestas opacas. O OIT some com Standard+alpha em
 * geometria simples; as arestas (LineSystem) continuam visíveis.
 */
function createClipGizmo(scene: Scene): ClipGizmo {
  const faces: ClipFace[] = ['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ'];
  const gizmo: ClipGizmo = {
    faces: faces.map((face) => {
      const plane = MeshBuilder.CreateBox(`corte-${face}`, { size: 1 }, scene);
      plane.isPickable = false;
      plane.material = translucentPlaneMat(`corte-${face}-mat`, scene, CLIP_FACE_COLOR[face]);
      return plane;
    }),
    edges: MeshBuilder.CreateLineSystem('corte-arestas', {
      lines: boxEdges([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]),
      colors: boxEdgeColors(),
      updatable: true,
    }, scene),
  };
  gizmo.edges.isPickable = false;
  return gizmo;
}

function translucentPlaneMat(name: string, scene: Scene, color: Color3): StandardMaterial {
  const mat = new StandardMaterial(name, scene);
  mat.diffuseColor = color;
  mat.emissiveColor = color.scale(0.55);
  mat.specularColor = Color3.Black();
  mat.alpha = 0.28;
  mat.backFaceCulling = false;
  return mat;
}

const CLIP_THICK = 0.0008;

function layoutClipGizmo(
  gizmo: ClipGizmo,
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): void {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  const sx = Math.max(x1 - x0, 1e-4);
  const sy = Math.max(y1 - y0, 1e-4);
  const sz = Math.max(z1 - z0, 1e-4);
  const pad = 1.04;
  const { faces } = gizmo;
  faces[0].position.set(x0, cy, cz); faces[0].scaling.set(CLIP_THICK, sy * pad, sz * pad);
  faces[1].position.set(x1, cy, cz); faces[1].scaling.set(CLIP_THICK, sy * pad, sz * pad);
  faces[2].position.set(cx, y0, cz); faces[2].scaling.set(sx * pad, CLIP_THICK, sz * pad);
  faces[3].position.set(cx, y1, cz); faces[3].scaling.set(sx * pad, CLIP_THICK, sz * pad);
  faces[4].position.set(cx, cy, z0); faces[4].scaling.set(sx * pad, sy * pad, CLIP_THICK);
  faces[5].position.set(cx, cy, z1); faces[5].scaling.set(sx * pad, sy * pad, CLIP_THICK);
  for (const p of faces) p.refreshBoundingInfo();
  MeshBuilder.CreateLineSystem('corte-arestas', {
    lines: boxEdges(min, max),
    colors: boxEdgeColors(),
    instance: gizmo.edges,
    updatable: true,
  }, gizmo.edges.getScene());
}

function setClipGizmoEnabled(gizmo: ClipGizmo, enabled: boolean): void {
  for (const f of gizmo.faces) f.setEnabled(enabled);
  gizmo.edges.setEnabled(enabled);
}

function boxEdges(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): Vector3[][] {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const p = (x: number, y: number, z: number) => new Vector3(x, y, z);
  return [
    [p(x0, y0, z0), p(x1, y0, z0)], [p(x0, y1, z0), p(x1, y1, z0)],
    [p(x0, y0, z1), p(x1, y0, z1)], [p(x0, y1, z1), p(x1, y1, z1)],
    [p(x0, y0, z0), p(x0, y1, z0)], [p(x1, y0, z0), p(x1, y1, z0)],
    [p(x0, y0, z1), p(x0, y1, z1)], [p(x1, y0, z1), p(x1, y1, z1)],
    [p(x0, y0, z0), p(x0, y0, z1)], [p(x1, y0, z0), p(x1, y0, z1)],
    [p(x0, y1, z0), p(x0, y1, z1)], [p(x1, y1, z0), p(x1, y1, z1)],
  ];
}

function boxEdgeColors(): Color4[][] {
  const x = new Color4(1, 0.42, 0.42, 1);
  const y = new Color4(0.4, 0.95, 0.55, 1);
  const z = new Color4(0.45, 0.65, 1, 1);
  const pair = (c: Color4) => [c, c] as [Color4, Color4];
  return [
    pair(x), pair(x), pair(x), pair(x),
    pair(y), pair(y), pair(y), pair(y),
    pair(z), pair(z), pair(z), pair(z),
  ];
}

main().catch((err) => {
  console.error(err);
  const loading = document.getElementById('loading');
  if (loading) loading.textContent = `Erro ao carregar: ${err instanceof Error ? err.message : err}`;
});
