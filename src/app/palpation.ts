import { Color3, Matrix, MeshBuilder, StandardMaterial, Vector3, type Mesh, type Scene } from '@babylonjs/core';
import type { SoftBody } from '../physics/softBody';

/** Constante de tempo da suavização da força exibida (s). */
const FORCE_SMOOTHING = 0.06;
/** Raio visual mínimo (m). A física continua usando `radius`. */
const MIN_VISUAL_RADIUS = 0.012;

export interface CurvePoint { depthMm: number; forceN: number }

/**
 * Dedo virtual: esfera que segue a ponta do indicador em espaço mundo.
 * O contato com o tecido é a interseção da esfera com a superfície de física.
 */
export class Palpation {
  tracking = false;
  contacting = false;
  depth = 0;
  force = 0;
  radius = 0.006;
  current: CurvePoint[] = [];
  previous: CurvePoint[] = [];

  readonly probeMesh: Mesh;
  private readonly probeMat: StandardMaterial;
  private readonly target = new Vector3();
  private readonly position = new Vector3();
  private readonly axisWorld = new Vector3(0, -1, 0);
  private readonly local = new Vector3();
  private readonly axisLocal = new Vector3(0, -1, 0);
  private readonly invWorld = new Matrix();

  constructor(
    scene: Scene,
    private readonly body: SoftBody,
    private readonly mesh: Mesh,
  ) {
    this.probeMesh = MeshBuilder.CreateSphere('dedo', { diameter: 2, segments: 32 }, scene);
    this.probeMat = new StandardMaterial('dedo_mat', scene);
    this.probeMat.diffuseColor = new Color3(0.96, 0.58, 0.4);
    this.probeMat.emissiveColor = new Color3(0.08, 0.03, 0.015);
    this.probeMat.specularColor = new Color3(0.45, 0.38, 0.32);
    this.probeMat.specularPower = 64;
    this.probeMat.alpha = 0.55;
    this.probeMat.backFaceCulling = false;
    this.probeMat.needDepthPrePass = true;
    this.probeMesh.material = this.probeMat;
    this.probeMesh.isPickable = false;
    this.probeMesh.receiveShadows = true;
    this.probeMesh.scaling.setAll(Math.max(this.radius, MIN_VISUAL_RADIUS));
    this.probeMesh.setEnabled(true);
  }

  /**
   * Alvo em espaço mundo e eixo da ativação (para dentro da cena).
   * A malha do dedo fica sempre visível; a física só liga com `tracking`.
   * O dedo acompanha o alvo no mesmo quadro (sem teto de velocidade).
   */
  setHandTarget(world: Vector3, axisWorld: Vector3, tracking: boolean): void {
    this.tracking = tracking;
    this.target.copyFrom(world);
    if (axisWorld.lengthSquared() > 1e-12) this.axisWorld.copyFrom(axisWorld);
  }

  /** Chamado a cada quadro, antes da física. */
  update(_dt: number): void {
    const probe = this.body.probe;
    this.position.copyFrom(this.target);

    this.mesh.getWorldMatrix().invertToRef(this.invWorld);
    Vector3.TransformCoordinatesToRef(this.position, this.invWorld, this.local);
    Vector3.TransformNormalToRef(this.axisWorld, this.invWorld, this.axisLocal);
    if (this.axisLocal.lengthSquared() < 1e-12) this.axisLocal.set(0, -1, 0);
    else this.axisLocal.normalize();

    if (this.tracking) {
      probe.active = true;
      probe.radius = this.radius;
      probe.center[0] = this.local.x;
      probe.center[1] = this.local.y;
      probe.center[2] = this.local.z;
      probe.axis[0] = this.axisLocal.x;
      probe.axis[1] = this.axisLocal.y;
      probe.axis[2] = this.axisLocal.z;
    } else if (probe.active) {
      probe.active = false;
      this.body.wake();
    }

    this.probeMesh.position.copyFrom(this.position);
    this.probeMesh.scaling.setAll(Math.max(this.radius, MIN_VISUAL_RADIUS));
    this.probeMesh.setEnabled(true);
  }

  /** Chamado a cada quadro, depois da física: lê a força e registra a curva. */
  afterPhysics(dt: number): void {
    const r = this.body.reaction;
    const raw = this.body.probe.active ? Math.hypot(r[0], r[1], r[2]) : 0;
    const a = 1 - Math.exp(-dt / FORCE_SMOOTHING);
    this.force += (raw - this.force) * a;

    if (!this.tracking) {
      this.depth = 0;
      this.contacting = false;
      return;
    }

    const dist = this.body.surfaceDistance(this.local.x, this.local.y, this.local.z);
    this.depth = Math.max(0, this.radius - dist);
    const contacting = this.depth > 1e-5 || raw > 0.02;
    if (contacting && !this.contacting) {
      if (this.current.length > 1) this.previous = this.current;
      this.current = [];
    }
    this.contacting = contacting;
    if (!contacting) return;
    const last = this.current[this.current.length - 1];
    const point = { depthMm: this.depth * 1000, forceN: this.force };
    if (!last || Math.abs(last.depthMm - point.depthMm) > 0.02 || Math.abs(last.forceN - point.forceN) > 0.005)
      this.current.push(point);
  }
}
