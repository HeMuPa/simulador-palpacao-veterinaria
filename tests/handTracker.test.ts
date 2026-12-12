import { describe, expect, it } from 'vitest';
import { resolveHandSide } from '../src/app/handTracker';

describe('resolveHandSide', () => {
  it('track novo de frente ou palma à câmera trava no lado detectado', () => {
    expect(resolveHandSide('right', null, 0)).toEqual({ side: 'right', settled: 'right' });
    expect(resolveHandSide('left', null, Math.PI)).toEqual({ side: 'left', settled: 'left' });
  });

  it('track novo de perfil usa o lado detectado e não trava', () => {
    expect(resolveHandSide('right', null, Math.PI / 2)).toEqual({ side: 'right', settled: null });
    expect(resolveHandSide('left', null, -Math.PI / 2)).toEqual({ side: 'left', settled: null });
  });

  it('ao sair do perfil, trava no lado daquele quadro', () => {
    const profile = resolveHandSide('left', null, Math.PI / 2);
    expect(profile.settled).toBeNull();
    expect(resolveHandSide('right', profile.settled, 0.2)).toEqual({ side: 'right', settled: 'right' });
  });

  it('já travado ignora o MediaPipe, inclusive de perfil', () => {
    expect(resolveHandSide('left', 'right', Math.PI / 2)).toEqual({ side: 'right', settled: 'right' });
    expect(resolveHandSide('left', 'right', 0)).toEqual({ side: 'right', settled: 'right' });
  });

  it('depois de perder a mão (settled = null), um track de frente pode ser o outro lado', () => {
    expect(resolveHandSide('left', null, 0)).toEqual({ side: 'left', settled: 'left' });
  });
});
