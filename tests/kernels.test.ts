import { describe, expect, it } from 'vitest';
import { springForce } from '../src/physics/springForce';
import { wasmSpringForce } from '../src/physics/native/runtime';
import { createAbdomen } from '../src/physics/organs';
import { defaultMaterials, hangingFaceGrid } from './helpers';

const L0 = 0.0035, K1 = 16000, K2 = 3e9, EPS = 0.25;

describe('kernels WASM SIMD', () => {
  it('exporta spring_force igual à eq. 1 em TypeScript (float32)', () => {
    const wasm = wasmSpringForce(0, L0, K1, K2, EPS);
    expect(wasm).not.toBeNull();
    expect(wasm).toBeCloseTo(0, 6);
    for (const dl of [-3e-3, -5e-4, -1e-4, 1e-4, 5e-4, 2e-3, 4e-3]) {
      expect(wasmSpringForce(dl, L0, K1, K2, EPS)).toBeCloseTo(springForce(dl, L0, K1, K2, EPS), 5);
    }
  });

  it('o corpo usa os kernels SIMD neste ambiente', () => {
    const body = createAbdomen(hangingFaceGrid(), defaultMaterials());
    expect(body.usesSimd).toBe(true);
  });
});
