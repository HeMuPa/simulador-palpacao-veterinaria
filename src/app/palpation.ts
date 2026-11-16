import {
  Axis, Color3, Matrix, MeshBuilder, PointerEventTypes, Quaternion, Ray,
  StandardMaterial, TransformNode, Vector3,
  type AbstractMesh, type Mesh, type Scene,
} from '@babylonjs/core';
import type { SoftBody } from '../physics/softBody';

/** Alvo da palpação: órgão deformável ou o tronco do gato. */
export interface Palpable {
  readonly mesh: Mesh;
  readonly body: SoftBody;
  readonly label: string;
}

/** Velocidade máxima do dedo (m/s): o tecido acompanha e o contato não "atravessa". */
const MAX_SPEED = 0.025;
/** Arraste vertical (px) que leva à profundidade máxima. */
const DRAG_PIXELS = 220;
/** Constante de tempo da suavização da força exibida (s). */
const FORCE_SMOOTHING = 0.06;
/** Fração da distância câmera–contato usada como raio do trackball. */
const TRACKBALL_FRACTION = 0.15;
/** Mínimo de forceDir · normal para o dedo em profundidade 0 ficar fora do tecido. */
const MIN_OUTWARD = 0.05;
/** Comprimento da seta, em raios do dedo. */
const ARROW_LENGTH_RADII = 3;

export type PalpationMode = 'idle' | 'aiming' | 'pressing';
export interface CurvePoint { depthMm: number; forceN: number }

/**
 * Dedo virtual em dois estados: o primeiro clique fixa o ponto na pele; o
 * movimento do mouse aponta a direção da força (seta visível); o segundo
 * clique-e-arraste afunda o dedo nessa direção. Esc volta ao livre.
 */
export class Palpation {
  hovered: Palpable | null = null;
  active: Palpable | null = null;
  mode: PalpationMode = 'idle';
  depth = 0;
  force = 0;
  radius = 0.006;
  maxDepth = 0.01;
  current: CurvePoint[] = [];
  previous: CurvePoint[] = [];

  private targetDepth = 0;
  private startY = 0;
  private readonly contact = new Vector3();
  private readonly normal = new Vector3();
  private readonly forceDir = new Vector3();
  private readonly probeMesh: Mesh;
  private readonly probeMat: StandardMaterial;
  private readonly arrow: TransformNode;
  private readonly arrowQuat = new Quaternion();
  private readonly byMesh = new Map<AbstractMesh, Palpable>();
  private readonly pickRay = new Ray(Vector3.Zero(), Vector3.Forward());
  private readonly worldContact = new Vector3();
  private readonly worldDir = new Vector3();
  private readonly scratch = new Vector3();
  private readonly scratch2 = new Vector3();
  private readonly invWorld = new Matrix();
  private readonly onKeyDown = (evt: KeyboardEvent) => {
    if ((evt.key === 'Escape' || evt.code === 'Escape') && this.mode !== 'idle') {
      this.cancel();
      evt.preventDefault();
    }
  };

  constructor(private readonly scene: Scene, organs: Palpable[]) {
    for (const organ of organs) this.byMesh.set(organ.mesh, organ);
    this.probeMesh = MeshBuilder.CreateSphere('dedo', { diameter: 2, segments: 24 }, scene);
    this.probeMat = new StandardMaterial('dedo_mat', scene);
    this.probeMat.diffuseColor = new Color3(0.95, 0.78, 0.68);
    this.probeMat.specularColor = new Color3(0.2, 0.2, 0.2);
    this.probeMesh.material = this.probeMat;
    this.probeMesh.isPickable = false;
    this.probeMesh.setEnabled(false);

    this.arrow = this.createArrow(scene);

    scene.onPrePointerObservable.add((info) => {
      const evt = info.event as PointerEvent;
      if (info.type === PointerEventTypes.POINTERDOWN && evt.button === 0) {
        if (this.mode === 'idle') {
          const hit = this.pick(evt);
          if (!hit) return;
          this.select(hit.organ, hit.point, hit.normal);
          info.skipOnPointerObservable = true;
        } else if (this.mode === 'aiming') {
          this.beginPress(evt.clientY);
          info.skipOnPointerObservable = true;
        }
      } else if (info.type === PointerEventTypes.POINTERMOVE) {
        if (this.mode === 'pressing') {
          this.targetDepth = Math.min(this.maxDepth, Math.max(0, ((evt.clientY - this.startY) / DRAG_PIXELS) * this.maxDepth));
          info.skipOnPointerObservable = true;
        } else if (this.mode === 'aiming') {
          this.aimFromPointer(evt);
          if (evt.buttons & 1) info.skipOnPointerObservable = true;
        } else {
          this.hover(evt);
        }
      } else if (info.type === PointerEventTypes.POINTERUP && evt.button === 0) {
        if (this.mode === 'pressing') {
          this.endPress();
          info.skipOnPointerObservable = true;
        } else if (this.mode === 'aiming') {
          info.skipOnPointerObservable = true;
        }
      }
    });
    const canvas = scene.getEngine().getRenderingCanvas();
    if (canvas) {
      canvas.tabIndex = 0;
      canvas.addEventListener('keydown', this.onKeyDown);
    }
    window.addEventListener('keydown', this.onKeyDown, true);
  }

  /** Chamado a cada quadro, antes da física. */
  update(dt: number): void {
    const organ = this.active;
    if (!organ) return;
    const step = MAX_SPEED * dt;
    this.depth += Math.max(-step, Math.min(step, this.targetDepth - this.depth));

    const probe = organ.body.probe;
    const indenting = this.mode === 'pressing' || this.depth > 1e-6;
    if (!indenting) {
      probe.active = false;
      this.depth = 0;
      this.placeProbeMesh(organ, this.contact.add(this.forceDir.scale(this.radius)), 0.55);
      this.syncArrow(organ);
      return;
    }
    probe.active = true;
    probe.radius = this.radius;
    const c = this.contact.add(this.forceDir.scale(this.radius - this.depth));
    probe.center[0] = c.x; probe.center[1] = c.y; probe.center[2] = c.z;
    probe.axis[0] = -this.forceDir.x;
    probe.axis[1] = -this.forceDir.y;
    probe.axis[2] = -this.forceDir.z;
    this.placeProbeMesh(organ, c, 0.55);
    if (this.mode === 'aiming') this.syncArrow(organ);
    else this.arrow.setEnabled(false);
  }

  /** Chamado a cada quadro, depois da física: lê a força e registra a curva. */
  afterPhysics(dt: number): void {
    const organ = this.active;
    const r = organ?.body.reaction;
    const raw = organ && r && organ.body.probe.active
      ? Math.max(0, r[0] * this.forceDir.x + r[1] * this.forceDir.y + r[2] * this.forceDir.z)
      : 0;
    const a = 1 - Math.exp(-dt / FORCE_SMOOTHING);
    this.force += (raw - this.force) * a;
    if (organ && (this.mode === 'pressing' || this.depth > 1e-6)) {
      const last = this.current[this.current.length - 1];
      const point = { depthMm: this.depth * 1000, forceN: this.force };
      if (!last || Math.abs(last.depthMm - point.depthMm) > 0.02 || Math.abs(last.forceN - point.forceN) > 0.005)
        this.current.push(point);
    }
  }

  /** Encerra a palpação na hora (Esc, ou os parâmetros do órgão tocado mudaram). */
  cancel(): void {
    if (this.mode === 'idle' && !this.active) return;
    if (this.active) {
      this.active.body.probe.active = false;
      this.active.body.wake();
    }
    this.active = null;
    this.hovered = null;
    this.mode = 'idle';
    this.depth = this.targetDepth = 0;
    this.probeMesh.setEnabled(false);
    this.arrow.setEnabled(false);
  }

  private select(organ: Palpable, point: Vector3, normal: Vector3): void {
    if (this.active && this.active !== organ) this.active.body.probe.active = false;
    this.active = organ;
    this.hovered = organ;
    this.mode = 'aiming';
    this.targetDepth = 0;
    this.depth = 0;
    this.contact.copyFrom(point);
    this.normal.copyFrom(normal);
    this.forceDir.copyFrom(normal);
    this.alignWithPhysicsSurface(organ);
    if (this.current.length > 1) this.previous = this.current;
    this.current = [];
    organ.body.wake();
    this.placeProbeMesh(organ, this.contact.add(this.forceDir.scale(this.radius)), 0.55);
    this.syncArrow(organ);
  }

  private beginPress(clientY: number): void {
    if (this.current.length > 1) this.previous = this.current;
    this.current = [];
    this.mode = 'pressing';
    this.startY = clientY;
    this.targetDepth = 0;
    this.arrow.setEnabled(false);
    this.active?.body.wake();
  }

  private endPress(): void {
    this.mode = 'aiming';
    this.targetDepth = 0;
    if (this.active) {
      this.active.body.probe.active = false;
      this.syncArrow(this.active);
    }
  }

  /**
   * A superfície de física (voxels) difere da visível em até meio voxel. Desloca
   * o ponto de contato ao longo da normal (sphere tracing) para que a
   * profundidade 0 coincida com o primeiro toque real no tecido simulado.
   */
  private alignWithPhysicsSurface(organ: Palpable): void {
    const r = this.radius, limit = 0.004;
    let shift = 0;
    for (let i = 0; i < 8; i++) {
      const c = this.contact.add(this.normal.scale(r));
      const gap = organ.body.surfaceDistance(c.x, c.y, c.z) - r;
      if (Math.abs(gap) < 2e-5) break;
      const move = Math.max(-limit - shift, Math.min(limit - shift, -gap));
      if (Math.abs(move) < 1e-7) break;
      this.contact.addInPlace(this.normal.scale(move));
      shift += move;
    }
  }

  private hover(evt: PointerEvent): void {
    const hit = this.pick(evt);
    this.hovered = hit?.organ ?? null;
    if (!hit) { this.probeMesh.setEnabled(false); return; }
    this.placeProbeMesh(hit.organ, hit.point.add(hit.normal.scale(this.radius)), 0.22);
  }

  /** Trackball em torno do contato: o raio do mouse define forceDir. */
  private aimFromPointer(evt: PointerEvent): void {
    const organ = this.active;
    const camera = this.scene.activeCamera;
    if (!organ || !camera) return;
    const world = organ.mesh.getWorldMatrix();
    Vector3.TransformCoordinatesToRef(this.contact, world, this.worldContact);
    const dist = Vector3.Distance(camera.globalPosition, this.worldContact);
    const sphereR = TRACKBALL_FRACTION * Math.max(dist, 0.05);
    const { x, y } = this.canvasXY(evt);
    this.scene.createPickingRayToRef(x, y, null, this.pickRay, camera);
    this.raySphereAim(this.pickRay, this.worldContact, sphereR, this.worldDir);
    world.invertToRef(this.invWorld);
    Vector3.TransformNormalToRef(this.worldDir, this.invWorld, this.forceDir);
    this.forceDir.normalize();
    this.clampOutward();
    this.placeProbeMesh(organ, this.contact.add(this.forceDir.scale(this.radius)), 0.55);
    this.syncArrow(organ);
  }

  /**
   * Interseção do raio com a frente da esfera; se falhar, o ponto da esfera
   * mais próximo do raio. O resultado (hit − centro) vai em `dst`.
   */
  private raySphereAim(ray: Ray, center: Vector3, radius: number, dst: Vector3): void {
    const ox = ray.origin.x - center.x, oy = ray.origin.y - center.y, oz = ray.origin.z - center.z;
    const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
    const halfB = dx * ox + dy * oy + dz * oz;
    const c = ox * ox + oy * oy + oz * oz - radius * radius;
    const disc = halfB * halfB - c;
    if (disc >= 0) {
      const t = -halfB - Math.sqrt(disc);
      if (t > 1e-6) {
        dst.copyFrom(ray.direction).scaleInPlace(t).addInPlace(ray.origin).subtractInPlace(center);
        if (dst.lengthSquared() > 1e-16) { dst.normalize(); return; }
      }
    }
    const tClosest = Math.max(0, -halfB);
    this.scratch.copyFrom(ray.direction).scaleInPlace(tClosest).addInPlace(ray.origin).subtractInPlace(center);
    if (this.scratch.lengthSquared() < 1e-16) {
      dst.copyFrom(ray.direction).scaleInPlace(-1);
    } else {
      dst.copyFrom(this.scratch).normalize();
    }
  }

  /** Impede forceDir de apontar para dentro da pele (profundidade 0 enterraria o dedo). */
  private clampOutward(): void {
    const d = Vector3.Dot(this.forceDir, this.normal);
    if (d >= MIN_OUTWARD) return;
    this.scratch.copyFrom(this.forceDir).subtractInPlace(this.normal.scale(d));
    const tLen = this.scratch.length();
    if (tLen < 1e-8) {
      this.forceDir.copyFrom(this.normal);
      return;
    }
    const s = Math.sqrt(1 - MIN_OUTWARD * MIN_OUTWARD);
    this.scratch.scaleInPlace(s / tLen);
    this.forceDir.copyFrom(this.normal).scaleInPlace(MIN_OUTWARD).addInPlace(this.scratch);
    this.forceDir.normalize();
  }

  /** Raio do mouse contra os órgãos deformáveis; ponto e normal no espaço local do mesh. */
  private pick(evt: PointerEvent): { organ: Palpable; point: Vector3; normal: Vector3 } | null {
    const { x, y } = this.canvasXY(evt);
    const hit = this.scene.pick(x, y, (m) => this.byMesh.has(m) && m.isEnabled() && m.isPickable);
    if (!hit?.hit || !hit.pickedMesh || !hit.pickedPoint) return null;
    const organ = this.byMesh.get(hit.pickedMesh)!;
    const inv = organ.mesh.getWorldMatrix().clone().invert();
    const point = Vector3.TransformCoordinates(hit.pickedPoint, inv);
    const worldNormal = hit.getNormal(true, true) ?? Vector3.Up();
    const normal = Vector3.TransformNormal(worldNormal, inv).normalize();
    // a normal deve apontar para fora, na direção da câmera
    const toCamera = this.scene.activeCamera!.globalPosition.subtract(hit.pickedPoint);
    if (Vector3.Dot(worldNormal, toCamera) < 0) normal.scaleInPlace(-1);
    return { organ, point, normal };
  }

  private canvasXY(evt: PointerEvent): { x: number; y: number } {
    const rect = (this.scene.getEngine().getRenderingCanvas() as HTMLCanvasElement).getBoundingClientRect();
    return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
  }

  private placeProbeMesh(organ: Palpable, localCenter: Vector3, alpha: number): void {
    const world: Matrix = organ.mesh.getWorldMatrix();
    this.probeMesh.position.copyFrom(Vector3.TransformCoordinates(localCenter, world));
    this.probeMesh.scaling.setAll(this.radius);
    this.probeMat.alpha = alpha;
    this.probeMesh.setEnabled(true);
  }

  private createArrow(scene: Scene): TransformNode {
    const root = new TransformNode('forceArrow', scene);
    const mat = new StandardMaterial('forceArrow_mat', scene);
    mat.diffuseColor = new Color3(0.95, 0.7, 0.15);
    mat.emissiveColor = new Color3(0.7, 0.45, 0.05);
    mat.specularColor = Color3.Black();
    const shaft = MeshBuilder.CreateCylinder('forceArrowShaft', { height: 0.72, diameter: 0.16, tessellation: 12 }, scene);
    shaft.position.y = 0.36;
    const head = MeshBuilder.CreateCylinder('forceArrowHead', { height: 0.28, diameterTop: 0, diameterBottom: 0.32, tessellation: 12 }, scene);
    head.position.y = 0.86;
    for (const mesh of [shaft, head]) {
      mesh.parent = root;
      mesh.material = mat;
      mesh.isPickable = false;
    }
    root.setEnabled(false);
    return root;
  }

  private syncArrow(organ: Palpable): void {
    const world = organ.mesh.getWorldMatrix();
    const length = Math.max(this.radius * ARROW_LENGTH_RADII, 0.018);
    Vector3.TransformCoordinatesToRef(this.contact, world, this.worldContact);
    this.scratch.copyFrom(this.forceDir).scaleInPlace(-1);
    Vector3.TransformNormalToRef(this.scratch, world, this.worldDir);
    this.worldDir.normalize();
    this.alignLocalY(this.worldDir);
    // Origem fora da pele, ponta no contato: a seta aponta para dentro e não fica atrás da superfície.
    this.scratch.copyFrom(this.worldDir).scaleInPlace(-length);
    this.arrow.position.copyFrom(this.worldContact).addInPlace(this.scratch);
    this.arrow.scaling.setAll(length);
    this.arrow.setEnabled(true);
  }

  /** Rotação que alinha o +Y local de `arrow` com `dir` (espaço mundo). */
  private alignLocalY(dir: Vector3): void {
    const dot = Vector3.Dot(Axis.Y, dir);
    if (dot > 0.9999) {
      this.arrowQuat.set(0, 0, 0, 1);
    } else if (dot < -0.9999) {
      Quaternion.RotationAxisToRef(Axis.X, Math.PI, this.arrowQuat);
    } else {
      Vector3.CrossToRef(Axis.Y, dir, this.scratch2);
      this.scratch2.normalize();
      Quaternion.RotationAxisToRef(this.scratch2, Math.acos(Math.max(-1, Math.min(1, dot))), this.arrowQuat);
    }
    this.arrow.rotationQuaternion = this.arrowQuat;
  }
}
