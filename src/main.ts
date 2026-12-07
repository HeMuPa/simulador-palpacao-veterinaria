import '@babylonjs/loaders/glTF';
import {
  ArcRotateCamera, Axis, Color3, Color4, DirectionalLight, DynamicTexture, Engine, ImportMeshAsync,
  LinesMesh, Mesh, MeshBuilder, Ray, Scene, StandardMaterial, Texture, Vector3, VertexBuffer, type PBRMaterial,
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
import { ViewDepthField } from './app/handCollision';
import { projectHand, tipInCamera, TIP, type P3 } from './app/handPose';
import {
  boxMinMax, loadCalibration, materialsOf, resolveUpdateBox, restAabb, saveCalibration,
  type Calibration, type UpdateBox,
} from './app/calibration';
import { Panel } from './ui/panel';
import { drawForceGraph } from './ui/forceGraph';

const fmt = (v: number, d: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });

/** Metros no plano da vista para um deslocamento de 1 quadro (ganho 1). */
const HAND_XY_SCALE = 0.14;
/** Metros ao longo da vista para ρ − 1 = 1 (mão ~2× maior no quadro, ganho 1). */
const HAND_Z_SCALE = 0.28;
/** Folga extra além do raio visual, para o centro do dedo ficar fora da pele (m). */
const HAND_REST_GAP = 0.01;
/** Se o raio da câmera não acertar o gato, recua este tanto a partir do alvo (m). */
const HAND_REST_FALLBACK = 0.16;
/**
 * Mão 3D projetada na clínica (handPose.ts): metros de cena por metro de mão real, para os
 * lados/cima e para a frente (×Sensibilidade do painel), e escala da mão desenhada.
 */
const HAND_LATERAL_GAIN = 1;
const HAND_DEPTH_GAIN = 1;
const HAND_SCALE = 0.7;
/**
 * Folga mínima (m) entre cada um dos 21 pontos da mão e a pele do gato: a espessura da
 * mão naquele ponto (punho, base do polegar, nós, juntas, pontas). Com a mão em tamanho real.
 */
const HAND_CLEARANCE = [
  0.018, // punho
  0.016, 0.012, 0.01, 0.008, // polegar
  0.012, 0.009, 0.008, 0.007, // indicador
  0.012, 0.009, 0.008, 0.007, // médio
  0.012, 0.009, 0.008, 0.007, // anelar
  0.011, 0.008, 0.007, 0.006, // mínimo
];
/** Pontos da mão principal que podem afundar na pele (última junta e ponta do indicador). */
const PALPATING_POINTS = [7, 8];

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
  scene.clearColor = CLINIC_BACKGROUND.clone();
  scene.skipPointerMovePicking = true;
  scene.useOrderIndependentTransparency = true;

  // vista de três quartos, de cima; não desce abaixo do tampo da mesa do consultório
  const camera = new ArcRotateCamera('camera', Math.PI / 2 + 0.45, 1.18, 0.9, Vector3.Zero(), scene);
  camera.minZ = 0.005;
  camera.lowerRadiusLimit = 0.06;
  camera.upperRadiusLimit = 2.2;
  // rotação livre: passa pelos polos e olha por baixo do gato
  camera.lowerBetaLimit = null;
  camera.upperBetaLimit = null;
  camera.allowUpsideDown = true;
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
  // Corpo do gato em repouso, no mundo, para a mão não o atravessar (handCollision.ts)
  const catField = (() => {
    catMesh.computeWorldMatrix(true);
    const local = catMesh.getVerticesData(VertexBuffer.PositionKind)!;
    const world = new Float32Array(local.length);
    const wm = catMesh.getWorldMatrix(), tmp = new Vector3();
    for (let i = 0; i < local.length; i += 3) {
      Vector3.TransformCoordinatesFromFloatsToRef(local[i], local[i + 1], local[i + 2], wm, tmp);
      world[i] = tmp.x; world[i + 1] = tmp.y; world[i + 2] = tmp.z;
    }
    return new ViewDepthField(world, catMesh.getIndices()!);
  })();
  const furSrc = catMesh.material as PBRMaterial;
  const furAlbedo = furSrc.albedoTexture as Texture | null;
  const furBump = furSrc.bumpTexture;
  const checker = checkerTexture(scene);
  // Xadrez por padrão; a pelagem volta pelo menu Visualização.
  const furMat = new StandardMaterial('pelagem', scene);
  furMat.diffuseColor = Color3.White();
  const applyFur = (on: boolean) => {
    furMat.diffuseTexture = on ? furAlbedo : checker;
    furMat.bumpTexture = on ? furBump : null;
    const spec = on ? 0.06 : 0.08;
    furMat.specularColor = new Color3(spec, spec, spec);
    furMat.specularPower = on ? 24 : 32;
  };
  applyFur(false);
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
  const applyViewMode = (groupId: string, mode: ViewMode) => {
    const g = ORGAN_GROUPS.find((x) => x.id === groupId)!;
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
    tracker.setFilterParams(cal.probe.minCutoff, cal.probe.beta, cal.probe.dCutoff);
  };
  applyProbe();
  const handDebug = new HandDebugView(video, overlay);
  const handRight = new Vector3();
  const handUp = new Vector3();
  const handForward = new Vector3();
  const handWorld = new Vector3();
  const restRay = new Ray(Vector3.Zero(), Vector3.Forward());
  // Mãos com pele (malha deformada pelos 21 pontos): a malha é uma mão direita; a esquerda é espelhada
  const handMeshes = {
    right: new HandMesh(scene, handRig, handRig.hand !== 'right'),
    left: new HandMesh(scene, handRig, handRig.hand !== 'left'),
  };
  for (const h of Object.values(handMeshes)) clinic.shadows.addShadowCaster(h.mesh);
  const hideHands = () => { handMeshes.right.setVisible(false); handMeshes.left.setVisible(false); };
  const handPoints = Array.from({ length: 21 }, () => new Vector3());
  /** Esqueleto com as proporções da malha (HandSkin.retarget): pele, colisão e dedo usam este. */
  const fitted: P3[] = [];
  const projected: P3[] = [];
  const handHome = new Vector3();
  /** Quanto o centro do dedo que palpa pode passar da pele: profundidade máxima − raio do dedo. */
  const palpatingAllowance = () => Math.max(0, cal.probe.maxDepthMm / 1000 - palpation.radius);
  const allowance = new Array<number>(21).fill(0);
  /** Penetração permitida por ponto: folga negativa (fora da pele), exceto o indicador da principal. */
  const handAllowance = (primary: boolean) => {
    for (let i = 0; i < 21; i++) allowance[i] = -HAND_CLEARANCE[i] * HAND_SCALE;
    if (primary) for (const i of PALPATING_POINTS) allowance[i] = palpatingAllowance();
    return allowance;
  };

  const cameraBasis = () => {
    handForward.copyFrom(camera.getForwardRay().direction);
    if (handForward.lengthSquared() < 1e-12) handForward.set(0, 0, 1);
    else handForward.normalize();
    // de cabeça para baixo (beta além do polo) o "cima" da tela é o oposto do upVector
    const flip = Math.sin(camera.beta) < 0 ? -1 : 1;
    Vector3.CrossToRef(handForward, camera.upVector.scale(flip), handRight);
    if (handRight.lengthSquared() < 1e-12) Vector3.CrossToRef(handForward, Axis.Y, handRight);
    handRight.normalize();
    Vector3.CrossToRef(handRight, handForward, handUp);
    handUp.normalize();
  };

  /** Centro do dedo logo fora da pele, na direção da câmera. */
  const restInFrontOfCat = () => {
    cameraBasis();
    const visR = Math.max(palpation.radius, 0.012);
    restRay.origin.copyFrom(camera.globalPosition);
    restRay.direction.copyFrom(handForward);
    restRay.length = Vector3.Distance(camera.globalPosition, camera.target) + 0.3;
    const hit = scene.pickWithRay(restRay, (m) => m === catMesh);
    if (hit?.hit && hit.pickedPoint) {
      handWorld.copyFrom(hit.pickedPoint);
      handWorld.addInPlace(handForward.scale(-(visR + HAND_REST_GAP)));
    } else {
      handWorld.copyFrom(camera.target);
      handWorld.addInPlace(handForward.scale(-HAND_REST_FALLBACK));
    }
  };

  /**
   * Mão na clínica. Com a pose 3D (worldLandmarks + PnP): a mão é projetada pelo
   * referencial do usuário (direita, cima, frente) nos eixos da câmera virtual, a partir
   * do ponto "casa" à frente da pele; aproximar a mão da webcam a leva para dentro da cena
   * e a perspectiva a deixa menor. Até duas mãos, com pele (HandMesh); a ponta do
   * indicador da mão principal é o dedo virtual (a física tem um dedo só). Sem pose,
   * cai no mapeamento 2D (fração do quadro).
   */
  const mapHand = (gain: number) => {
    const tip = tracker.fingertip, origin = tracker.origin;
    if (!tip || !origin) return;
    restInFrontOfCat();
    const primary = tracker.hands.find((h) => h.primary);
    if (primary) {
      // uma origem só (a ponta da mão principal no Recentrar): a outra mão fica onde
      // está em relação a ela, como na vida real
      if (!tracker.poseOrigin) tracker.poseOrigin = tipInCamera(primary.pose);
      handHome.copyFrom(handWorld);
      const R = handRight, U = handUp, F = handForward;
      catField.setView(R, U, F);
      const drawn = new Set<string>();
      hideHands();
      for (const hand of [primary, ...tracker.hands.filter((h) => !h.primary)]) {
        if (drawn.has(hand.side)) continue; // duas mãos com a mesma lateralidade: desenha a principal
        drawn.add(hand.side);
        projectHand(hand.pose, tracker.poseOrigin, {
          lateralGain: HAND_LATERAL_GAIN * gain, depthGain: HAND_DEPTH_GAIN * gain, handScale: HAND_SCALE,
        }, projected);
        projected.forEach((q, i) => {
          handPoints[i].copyFrom(handHome).addInPlaceFromFloats(
            R.x * q.x + U.x * q.y + F.x * q.z,
            R.y * q.x + U.y * q.y + F.y * q.z,
            R.z * q.x + U.z * q.y + F.z * q.z,
          );
        });
        const mesh = handMeshes[hand.side];
        mesh.skin.retarget(handPoints, fitted);
        // não atravessa o gato: recua a mão inteira ao longo da vista até sair dele
        const back = catField.pushBack(fitted, handAllowance(hand.primary));
        if (back > 0) for (const q of fitted) { q.x -= F.x * back; q.y -= F.y * back; q.z -= F.z * back; }
        if (hand.primary) handWorld.set(fitted[TIP].x, fitted[TIP].y, fitted[TIP].z);
        mesh.update(fitted);
      }
      return;
    }
    hideHands();
    const d = fingertipDelta(tip, origin, gain);
    handWorld.addInPlace(handRight.scale(d.x * HAND_XY_SCALE));
    handWorld.addInPlace(handUp.scale(d.y * HAND_XY_SCALE));
    handWorld.addInPlace(handForward.scale(d.z * HAND_Z_SCALE));
    catField.setView(handRight, handUp, handForward);
    const back = catField.pushBack([handWorld], [palpatingAllowance()]);
    if (back > 0) handWorld.addInPlace(handForward.scale(-back));
  };

  restInFrontOfCat();
  palpation.setHandTarget(handWorld, handForward, false);

  const viewport = document.getElementById('viewport')!;
  const tabSim = document.getElementById('tab-sim')!;
  const tabCam = document.getElementById('tab-cam')!;
  let cameraView = false;
  tabSim.addEventListener('click', () => {
    cameraView = false;
    viewport.classList.remove('camera-view');
    tabSim.classList.add('active');
    tabCam.classList.remove('active');
    engine.resize();
  });
  tabCam.addEventListener('click', () => {
    cameraView = true;
    viewport.classList.add('camera-view');
    tabCam.classList.add('active');
    tabSim.classList.remove('active');
  });

  let panel!: Panel;
  panel = new Panel(document.getElementById('panel')!, ORGAN_GROUPS, cal, {
    onViewMode: applyViewMode,
    onToggle: (name, value) => {
      if (name === 'oit') scene.useOrderIndependentTransparency = value;
      if (name === 'strain') organs.forEach((o) => { o.showStrain = value; o.invalidate(); });
      if (name === 'nodes') organs.forEach((o) => { o.showNodes = value; });
      if (name === 'clipPlanes') setClipGizmoEnabled(clipGizmo, value);
      if (name === 'fur') applyFur(value);
      if (name === 'clinic') {
        clinic.setVisible(value);
        scene.clearColor = value ? CLINIC_BACKGROUND.clone() : new Color4(0, 0, 0, 1);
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
    onRecenter: () => {
      if (!tracker.recenter()) {
        panel.setHandStatus('Mostre a mão para recentrar');
        return;
      }
      mapHand(cal.probe.gain ?? 1);
      palpation.setHandTarget(handWorld, handForward, true);
      panel.setHandStatus('Origem alinhada');
    },
  }, aabb);

  void tracker.start().then(() => panel.setHandStatus(tracker.describe()));

  // HUD
  const hudOrgan = document.getElementById('hud-organ')!;
  const hudForce = document.getElementById('hud-force-value')!;
  const hudBar = document.getElementById('hud-bar-fill')!;
  const hudDepth = document.getElementById('hud-depth')!;
  const hudOrganMax = document.getElementById('hud-organs-max-value')!;
  const GAUGE_FULL_N = 4;
  const ORGAN_GAUGE_FULL_N = 1;
  const ORGAN_GAUGE_SMOOTH = 0.06;
  const organGauges = (['kidney_right', 'kidney_left', 'bladder'] as const).map((id) => {
    const el = document.querySelector(`.hud-gauge[data-region="${id}"]`)!;
    return {
      region: REGION[id],
      el,
      fill: el.querySelector('.hud-gauge-fill') as HTMLElement,
      value: el.querySelector('.hud-gauge-value') as HTMLElement,
      smooth: 0,
    };
  });
  const totalNodes = body.n;
  const totalSprings = body.topo.springA.length;
  let lastStats = 0;
  let lastHandStatus = '';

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
      if (cameraView) handDebug.draw(tracker.landmarks);

      palpation.update(dt);
      const substeps = body.advance(dt);
      const stepped = substeps > 0;
      for (const o of organs) o.sync(stepped);
      if (stepped) cat.sync();
      palpation.afterPhysics(dt);

      hudOrgan.textContent = palpation.contacting
        ? 'Palpando'
        : palpation.tracking
          ? 'Mão detectada'
          : tracker.describe();
      hudOrgan.classList.toggle('active', palpation.contacting || palpation.tracking);
      hudForce.textContent = fmt(palpation.force, 2);
      hudBar.style.width = `${Math.min(100, (palpation.force / GAUGE_FULL_N) * 100)}%`;
      hudDepth.textContent = `Profundidade: ${fmt(palpation.depth * 1000, 1)} mm`;
      const organAlpha = 1 - Math.exp(-dt / ORGAN_GAUGE_SMOOTH);
      let peak = 0, peakIdx = -1;
      organGauges.forEach((g, i) => {
        g.smooth += (body.organForce[g.region] - g.smooth) * organAlpha;
        if (g.smooth > peak) { peak = g.smooth; peakIdx = i; }
      });
      hudOrganMax.textContent = fmt(peak, 2);
      organGauges.forEach((g, i) => {
        const shown = g.smooth < 5e-4 ? 0 : g.smooth;
        g.value.textContent = `${fmt(shown, 2)} N`;
        g.fill.style.width = `${Math.min(100, (shown / ORGAN_GAUGE_FULL_N) * 100)}%`;
        g.el.classList.toggle('peak', i === peakIdx && peak > 0.02);
      });
      drawForceGraph(panel.graph, palpation.current, palpation.previous, cal.probe.maxDepthMm);

      const now = performance.now();
      if (now - lastStats > 500) {
        lastStats = now;
        panel.stats.textContent = `Física: ${body.activeCount}/${totalNodes} nós, ${totalSprings} molas · ${substeps} subpassos/quadro · ${engine.getFps().toFixed(0)} fps`;
        const handMsg = tracker.describe();
        if (handMsg !== lastHandStatus) {
          lastHandStatus = handMsg;
          panel.setHandStatus(handMsg);
        }
      }
      scene.render();
    } catch (err) {
      panel.stats.textContent = `Erro no quadro: ${err instanceof Error ? err.message : err}`;
    }
  });

  window.addEventListener('resize', () => engine.resize());
  // Tecla G: grava 3 s dos dados brutos do MediaPipe e baixa um .json (diagnóstico)
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 'g' || e.repeat || tracker.capturing) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    panel.setHandStatus('Gravando 3 s dos dados da mão…');
    tracker.startCapture(3, (frames) => {
      const blob = new Blob([JSON.stringify({ app: 'palpacao-felina', frames })], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mao-mediapipe-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      panel.setHandStatus(`Gravado: ${frames.length} quadros (arquivo na pasta Downloads)`);
    });
  });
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
