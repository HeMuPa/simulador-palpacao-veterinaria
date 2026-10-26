import {
  Color3, Matrix, MeshBuilder, PointerEventTypes, StandardMaterial, Vector3,
  type AbstractMesh, type Mesh, type Scene,
} from '@babylonjs/core';
import type { DeformableOrgan } from './deformableOrgan';

/** Velocidade máxima do dedo (m/s): o tecido acompanha e o contato não "atravessa". */
const MAX_SPEED = 0.025;
/** Arraste vertical (px) que leva à profundidade máxima. */
const DRAG_PIXELS = 220;
/** Constante de tempo da suavização da força exibida (s). */
const FORCE_SMOOTHING = 0.06;

export interface CurvePoint { depthMm: number; forceN: number }

/**
 * Dedo virtual: clicar na pele do abdômen fixa o ponto de contato e a normal;
 * arrastar para baixo afunda o dedo ao longo da normal. A força vem da física
 * (um único corpo; o contato é só nas faces externas).
 */
export class Palpation {
  hovered: DeformableOrgan | null = null;
  active: DeformableOrgan | null = null;
  depth = 0;
  force = 0;
  radius = 0.006;
  maxDepth = 0.01;
  current: CurvePoint[] = [];
  previous: CurvePoint[] = [];

  private targetDepth = 0;
  private pressing = false;
  private startY = 0;
  private readonly contact = new Vector3();
  private readonly normal = new Vector3();
  private readonly probeMesh: Mesh;
  private readonly probeMat: StandardMaterial;
  private readonly byMesh = new Map<AbstractMesh, DeformableOrgan>();

  constructor(private readonly scene: Scene, organs: DeformableOrgan[]) {
    for (const organ of organs) this.byMesh.set(organ.mesh, organ);
    this.probeMesh = MeshBuilder.CreateSphere('dedo', { diameter: 2, segments: 24 }, scene);
    this.probeMat = new StandardMaterial('dedo_mat', scene);
    this.probeMat.diffuseColor = new Color3(0.95, 0.78, 0.68);
    this.probeMat.specularColor = new Color3(0.2, 0.2, 0.2);
    this.probeMesh.material = this.probeMat;
    this.probeMesh.isPickable = false;
    this.probeMesh.setEnabled(false);

    scene.onPrePointerObservable.add((info) => {
      const evt = info.event as PointerEvent;
      if (info.type === PointerEventTypes.POINTERDOWN && evt.button === 0) {
        const hit = this.pick(evt);
        if (!hit) return;
        this.begin(hit.organ, hit.point, hit.normal, evt.clientY);
        info.skipOnPointerObservable = true;
      } else if (info.type === PointerEventTypes.POINTERMOVE) {
        if (this.pressing) {
          this.targetDepth = Math.min(this.maxDepth, Math.max(0, ((evt.clientY - this.startY) / DRAG_PIXELS) * this.maxDepth));
          info.skipOnPointerObservable = true;
        } else if (!this.active) {
          this.hover(evt);
        }
      } else if (info.type === PointerEventTypes.POINTERUP && this.pressing) {
        this.pressing = false;
        this.targetDepth = 0;
        info.skipOnPointerObservable = true;
      }
    });
  }

  /** Chamado a cada quadro, antes da física. */
  update(dt: number): void {
    const organ = this.active;
    if (!organ) return;
    const step = MAX_SPEED * dt;
    this.depth += Math.max(-step, Math.min(step, this.targetDepth - this.depth));

    const probe = organ.body.probe;
    if (!this.pressing && this.depth <= 1e-6) {
      probe.active = false;
      organ.body.wake();
      this.active = null;
      this.depth = 0;
      this.probeMesh.setEnabled(false);
      return;
    }
    probe.active = true;
    probe.radius = this.radius;
    const c = this.contact.add(this.normal.scale(this.radius - this.depth));
    probe.center[0] = c.x; probe.center[1] = c.y; probe.center[2] = c.z;
    this.placeProbeMesh(organ, c, 0.55);
  }

  /** Chamado a cada quadro, depois da física: lê a força e registra a curva. */
  afterPhysics(dt: number): void {
    const organ = this.active;
    const r = organ?.body.reaction;
    const raw = organ && r ? Math.max(0, r[0] * this.normal.x + r[1] * this.normal.y + r[2] * this.normal.z) : 0;
    const a = 1 - Math.exp(-dt / FORCE_SMOOTHING);
    this.force += (raw - this.force) * a;
    if (organ) {
      const last = this.current[this.current.length - 1];
      const point = { depthMm: this.depth * 1000, forceN: this.force };
      if (!last || Math.abs(last.depthMm - point.depthMm) > 0.02 || Math.abs(last.forceN - point.forceN) > 0.005)
        this.current.push(point);
    }
  }

  private begin(organ: DeformableOrgan, point: Vector3, normal: Vector3, clientY: number): void {
    if (this.active && this.active !== organ) this.active.body.probe.active = false;
    this.active = organ;
    this.pressing = true;
    this.startY = clientY;
    this.targetDepth = 0;
    this.depth = 0;
    this.contact.copyFrom(point);
    this.normal.copyFrom(normal);
    this.alignWithPhysicsSurface(organ);
    if (this.current.length > 1) this.previous = this.current;
    this.current = [];
    organ.body.wake();
  }

  /** Encerra a palpação na hora (ex.: os parâmetros do órgão tocado mudaram). */
  cancel(): void {
    if (!this.active) return;
    this.active.body.probe.active = false;
    this.active.body.wake();
    this.active = null;
    this.pressing = false;
    this.depth = this.targetDepth = 0;
    this.probeMesh.setEnabled(false);
  }

  /**
   * A superfície de física (voxels) difere da visível em até meio voxel. Desloca
   * o ponto de contato ao longo da normal (sphere tracing) para que a
   * profundidade 0 coincida com o primeiro toque real no tecido simulado.
   */
  private alignWithPhysicsSurface(organ: DeformableOrgan): void {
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

  /** Raio do mouse contra os órgãos deformáveis; ponto e normal no espaço local do mesh. */
  private pick(evt: PointerEvent): { organ: DeformableOrgan; point: Vector3; normal: Vector3 } | null {
    const rect = (this.scene.getEngine().getRenderingCanvas() as HTMLCanvasElement).getBoundingClientRect();
    const hit = this.scene.pick(evt.clientX - rect.left, evt.clientY - rect.top, (m) => this.byMesh.has(m) && m.isEnabled());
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

  private placeProbeMesh(organ: DeformableOrgan, localCenter: Vector3, alpha: number): void {
    const world: Matrix = organ.mesh.getWorldMatrix();
    this.probeMesh.position.copyFrom(Vector3.TransformCoordinates(localCenter, world));
    this.probeMesh.scaling.setAll(this.radius);
    this.probeMat.alpha = alpha;
    this.probeMesh.setEnabled(true);
  }
}
