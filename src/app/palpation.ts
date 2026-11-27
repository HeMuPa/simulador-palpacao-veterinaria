import { Color3, Matrix, MeshBuilder, StandardMaterial, Vector3, type Mesh, type Scene } from '@babylonjs/core';
import type { SoftBody } from '../physics/softBody';

/** Velocidade máxima do dedo (m/s): acompanha a mão sem atravessar o tecido. */
const MAX_SPEED = 0.15;
/** Constante de tempo da suavização da força exibida (s). */
const FORCE_SMOOTHING = 0.06;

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

  private readonly probeMesh: Mesh;
  private readonly probeMat: StandardMaterial;
  private readonly target = new Vector3();
  private readonly position = new Vector3();
  private readonly axisWorld = new Vector3(0, -1, 0);
  private readonly local = new Vector3();
  private readonly axisLocal = new Vector3(0, -1, 0);
  private readonly invWorld = new Matrix();
  private hasPose = false;

  constructor(
    scene: Scene,
    private readonly body: SoftBody,
    private readonly mesh: Mesh,
  ) {
    this.probeMesh = MeshBuilder.CreateSphere('dedo', { diameter: 2, segments: 24 }, scene);
    this.probeMat = new StandardMaterial('dedo_mat', scene);
    this.probeMat.diffuseColor = new Color3(0.95, 0.78, 0.68);
    this.probeMat.specularColor = new Color3(0.2, 0.2, 0.2);
    this.probeMesh.material = this.probeMat;
    this.probeMesh.isPickable = false;
    this.probeMesh.setEnabled(false);
  }

  /**
   * Alvo em espaço mundo e eixo da ativação (para dentro da cena).
   * `snap` teleporta o dedo (recenter); senão ele anda no máximo MAX_SPEED.
   */
  setHandTarget(world: Vector3 | null, axisWorld?: Vector3, snap = false): void {
    if (!world) {
      this.tracking = false;
      return;
    }
    this.tracking = true;
    this.target.copyFrom(world);
    if (axisWorld && axisWorld.lengthSquared() > 1e-12) this.axisWorld.copyFrom(axisWorld);
    if (snap) {
      this.position.copyFrom(world);
      this.hasPose = true;
    }
  }

  /** Chamado a cada quadro, antes da física. */
  update(dt: number): void {
    const probe = this.body.probe;
    if (!this.tracking) {
      if (probe.active) {
        probe.active = false;
        this.body.wake();
      }
      this.depth = 0;
      this.contacting = false;
      this.hasPose = false;
      this.probeMesh.setEnabled(false);
      return;
    }

    if (!this.hasPose) {
      this.position.copyFrom(this.target);
      this.hasPose = true;
    } else {
      const dx = this.target.x - this.position.x;
      const dy = this.target.y - this.position.y;
      const dz = this.target.z - this.position.z;
      const dist = Math.hypot(dx, dy, dz);
      const step = MAX_SPEED * dt;
      if (dist <= step) {
        this.position.copyFrom(this.target);
      } else {
        const s = step / dist;
        this.position.x += dx * s;
        this.position.y += dy * s;
        this.position.z += dz * s;
      }
    }

    this.mesh.getWorldMatrix().invertToRef(this.invWorld);
    Vector3.TransformCoordinatesToRef(this.position, this.invWorld, this.local);
    Vector3.TransformNormalToRef(this.axisWorld, this.invWorld, this.axisLocal);
    if (this.axisLocal.lengthSquared() < 1e-12) this.axisLocal.set(0, -1, 0);
    else this.axisLocal.normalize();

    probe.active = true;
    probe.radius = this.radius;
    probe.center[0] = this.local.x;
    probe.center[1] = this.local.y;
    probe.center[2] = this.local.z;
    probe.axis[0] = this.axisLocal.x;
    probe.axis[1] = this.axisLocal.y;
    probe.axis[2] = this.axisLocal.z;

    this.probeMesh.position.copyFrom(this.position);
    this.probeMesh.scaling.setAll(this.radius);
    this.probeMat.alpha = this.contacting ? 0.7 : 0.4;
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
