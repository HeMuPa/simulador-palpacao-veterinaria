// Mostra a curva força × profundidade dos parâmetros padrão (npm run calibrate).
// Não falha: serve para ajustar os valores em src/physics/params.ts.
import { it } from 'vitest';
import { createAbdomen } from '../src/physics/organs';
import { DEFAULT_BLADDER } from '../src/physics/params';
import { defaultMaterials, pressCurve, skinOrganStackGrid } from './helpers';

it('curvas de calibração (pilha sintética pele–fill–rim)', () => {
  const depthsMm = [2, 4, 6, 8, 10];
  const depths = depthsMm.map((d) => d / 1000);
  const grid = skinOrganStackGrid();
  const rows: Record<string, string[]> = {
    'padrão': pressCurve(createAbdomen(grid, defaultMaterials()), depths, 0.006, 250).map((f) => f.toFixed(2)),
    'bexiga cheia (ref)': pressCurve(createAbdomen(grid, defaultMaterials({
      bladder: { ...DEFAULT_BLADDER, fullness: 1 },
    })), depths, 0.006, 250).map((f) => f.toFixed(2)),
  };
  console.log(`\nForça (N) por profundidade (mm): ${depthsMm.join(' | ')}`);
  for (const [name, f] of Object.entries(rows)) console.log(`  ${name.padEnd(22)} ${f.join(' | ')}`);
});
