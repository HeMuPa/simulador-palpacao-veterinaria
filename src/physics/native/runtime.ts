import type { Topology } from '../gridTopology';
import { kernelsWasmBytes } from './wasmBytes';

type I32 = number;

export interface KernelExports {
  memory: WebAssembly.Memory;
  spring_force: (dl: number, l0: number, k1: number, k2: number, eps: number) => number;
  add_springs: (
    x: I32, f: I32, sa: I32, sb: I32, rest: I32, k1: I32, k2: I32, eps: I32,
    region: I32, acc: I32, list: I32, n: I32, useList: I32,
  ) => void;
  add_tets: (
    x: I32, f: I32, tets: I32, rest: I32, kv: I32, tetRegion: I32, nodeRegion: I32,
    acc: I32, list: I32, n: I32, useList: I32,
  ) => void;
  add_support: (x: I32, xRest: I32, f: I32, ks: I32, active: I32, allActive: I32, n: I32) => void;
  integrate: (
    x: I32, v: I32, f: I32, xRest: I32, mass: I32, damp: I32,
    fixed: I32, inBox: I32, active: I32, hanging: I32,
    clip: I32, allActive: I32, dt: number, n: I32,
  ) => void;
  compact_springs: (a: I32, b: I32, active: I32, out: I32, n: I32) => number;
  compact_tets: (tets: I32, active: I32, out: I32, n: I32) => number;
  commit_organ_force: (acc: I32, out: I32) => void;
  zero_f32: (p: I32, n: I32) => void;
  bladder_volume: (x: I32, tets: I32, tetRegion: I32, nTets: I32) => number;
  body_area: (x: I32, faces: I32, xRest: I32, cut: number, nFaces: I32) => number;
  add_body_faces: (x: I32, f: I32, faces: I32, xRest: I32, cut: number, P: number, nFaces: I32) => void;
  add_probe: (
    x: I32, f: I32, faces: I32, nFaces: I32,
    cx: number, cy: number, cz: number, radius: number, kc: number, cull: number,
    reaction: I32,
  ) => void;
}

let cachedModule: WebAssembly.Module | null | undefined;

function loadModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    const raw = kernelsWasmBytes();
    const bytes = new Uint8Array(raw.byteLength);
    bytes.set(raw);
    if (!WebAssembly.validate(bytes)) {
      cachedModule = null;
      return null;
    }
    cachedModule = new WebAssembly.Module(bytes);
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

/** Byte offset of a view into the WASM linear memory. */
export function ptr(view: ArrayBufferView): number {
  return view.byteOffset;
}

/**
 * One WASM instance + bump allocator. Arrays are views into the same 16 MiB
 * memory the SIMD kernels read, so step() never copies x/f in or out.
 */
export class SimdRuntime {
  readonly exports: KernelExports;
  readonly memory: WebAssembly.Memory;
  private bump = 64;

  readonly x: Float32Array;
  readonly v: Float32Array;
  readonly f: Float32Array;
  readonly xRest: Float32Array;
  readonly mass: Float32Array;
  readonly damp: Float32Array;
  readonly supportK: Float32Array;
  readonly restLen: Float32Array;
  readonly springK1: Float32Array;
  readonly springK2: Float32Array;
  readonly springEps: Float32Array;
  readonly tetRest: Float32Array;
  readonly tetKv: Float32Array;
  readonly organAcc: Float32Array;
  readonly organForce: Float32Array;
  readonly reaction: Float32Array;
  readonly springA: Uint32Array;
  readonly springB: Uint32Array;
  readonly tets: Uint32Array;
  readonly islandSprings: Uint32Array;
  readonly islandTets: Uint32Array;
  readonly boundaryFaces: Uint32Array;
  readonly bladderFaces: Uint32Array;
  readonly tetRegion: Uint8Array;
  readonly nodeRegion: Uint8Array;
  readonly active: Uint8Array;
  readonly inBox: Uint8Array;
  readonly fixed: Uint8Array;
  readonly isHanging: Uint8Array;

  constructor(topo: Topology, fixed: Uint8Array) {
    const mod = loadModule();
    if (!mod) throw new Error('wasm simd kernels unavailable');
    const instance = new WebAssembly.Instance(mod);
    this.exports = instance.exports as unknown as KernelExports;
    this.memory = this.exports.memory;
    const n = topo.nodeCount;
    const nSprings = topo.springA.length;
    const nTets = topo.tets.length / 4;

    this.x = this.allocF32(n * 3);
    this.v = this.allocF32(n * 3);
    this.f = this.allocF32(n * 3);
    this.xRest = this.allocF32(n * 3);
    this.mass = this.allocF32(n);
    this.damp = this.allocF32(n);
    this.supportK = this.allocF32(n);
    this.restLen = this.allocF32(nSprings);
    this.springK1 = this.allocF32(nSprings);
    this.springK2 = this.allocF32(nSprings);
    this.springEps = this.allocF32(nSprings);
    this.tetRest = this.allocF32(nTets);
    this.tetKv = this.allocF32(nTets);
    this.organAcc = this.allocF32(5 * 3);
    this.organForce = this.allocF32(5);
    this.reaction = this.allocF32(3);

    this.springA = this.allocU32(nSprings);
    this.springB = this.allocU32(nSprings);
    this.tets = this.allocU32(nTets * 4);
    this.islandSprings = this.allocU32(nSprings);
    this.islandTets = this.allocU32(nTets);
    this.boundaryFaces = this.allocU32(topo.boundaryFaces.length);
    this.bladderFaces = this.allocU32(topo.bladderFaces.length);

    this.tetRegion = this.allocU8(nTets);
    this.nodeRegion = this.allocU8(n);
    this.active = this.allocU8(n);
    this.inBox = this.allocU8(n);
    this.fixed = this.allocU8(n);
    this.isHanging = this.allocU8(n);

    this.x.set(topo.rest);
    this.xRest.set(topo.rest);
    this.springA.set(topo.springA);
    this.springB.set(topo.springB);
    this.tets.set(topo.tets);
    this.boundaryFaces.set(topo.boundaryFaces);
    this.bladderFaces.set(topo.bladderFaces);
    this.tetRegion.set(topo.tetRegion);
    this.nodeRegion.set(topo.nodeRegion);
    this.isHanging.set(topo.isHanging);
    this.fixed.set(fixed);
    this.active.fill(1);
    this.inBox.fill(1);
  }

  private alloc(bytes: number, align: number): number {
    const p = (this.bump + align - 1) & ~(align - 1);
    const next = p + bytes;
    if (next > this.memory.buffer.byteLength - 65536) {
      throw new Error(`physics wasm heap exhausted (${next} bytes)`);
    }
    this.bump = next;
    return p;
  }

  private allocF32(n: number): Float32Array {
    return new Float32Array(this.memory.buffer, this.alloc(n * 4, 16), n);
  }

  private allocU32(n: number): Uint32Array {
    return new Uint32Array(this.memory.buffer, this.alloc(n * 4, 8), n);
  }

  private allocU8(n: number): Uint8Array {
    return new Uint8Array(this.memory.buffer, this.alloc(n, 8), n);
  }
}

export function tryCreateSimdRuntime(topo: Topology, fixed: Uint8Array): SimdRuntime | null {
  try {
    return new SimdRuntime(topo, fixed);
  } catch {
    return null;
  }
}

export function wasmSpringForce(dl: number, l0: number, k1: number, k2: number, eps: number): number | null {
  const mod = loadModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const sf = inst.exports.spring_force as KernelExports['spring_force'];
    return sf(dl, l0, k1, k2, eps);
  } catch {
    return null;
  }
}
