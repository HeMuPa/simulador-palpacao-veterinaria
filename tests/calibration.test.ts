// Mostra a curva força × profundidade dos parâmetros padrão (npm run calibrate).
// Não falha: serve para ajustar os valores em src/physics/params.ts.
import { it } from 'vitest';
import { createBladder, createKidney } from '../src/physics/organs';
import { DEFAULT_BLADDER, DEFAULT_KIDNEY } from '../src/physics/params';
import { loadGrids, pressCurve } from './helpers';

it('curvas de calibração', () => {
  const grids = loadGrids();
  const depthsMm = [2, 4, 6, 8, 10];
  const depths = depthsMm.map((d) => d / 1000);
  const rows: Record<string, string[]> = {
    'rim (dedo 6 mm)': pressCurve(createKidney(grids.kidney_left, DEFAULT_KIDNEY), depths).map((f) => f.toFixed(2)),
    'rim (sonda 1 mm)': pressCurve(createKidney(grids.kidney_left, DEFAULT_KIDNEY), depths, 0.00095).map((f) => f.toFixed(2)),
    'bexiga vazia': pressCurve(createBladder(grids.bladder, { ...DEFAULT_BLADDER, fullness: 0 }), depths).map((f) => f.toFixed(2)),
    'bexiga padrão': pressCurve(createBladder(grids.bladder, DEFAULT_BLADDER), depths).map((f) => f.toFixed(2)),
    'bexiga cheia': pressCurve(createBladder(grids.bladder, { ...DEFAULT_BLADDER, fullness: 1 }), depths).map((f) => f.toFixed(2)),
  };
  console.log(`\nForça (N) por profundidade (mm): ${depthsMm.join(' | ')}`);
  for (const [name, f] of Object.entries(rows)) console.log(`  ${name.padEnd(18)} ${f.join(' | ')}`);
  console.log('  referência artigo (rim de cabra, sonda 1,9 mm): ~0,01 | ~0,06 | ~0,13 | ~0,24 | ~0,36');
});
