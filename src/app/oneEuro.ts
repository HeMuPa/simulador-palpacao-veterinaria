/**
 * Filtro 1€ (Casiez, Roussel & Vogel, CHI 2012): passa-baixa cuja frequência
 * de corte sobe com a velocidade do sinal. Em repouso suaviza ruído; em
 * movimento acompanha sem o atraso de uma média fixa.
 */
export class OneEuroFilter {
  private hatX = 0;
  private hatDx = 0;
  private prevX = 0;
  private prevT = 0;
  private primed = false;

  reset(): void {
    this.primed = false;
  }

  filter(x: number, t: number, minCutoff: number, beta: number, dCutoff: number): number {
    if (!this.primed) {
      this.primed = true;
      this.hatX = x;
      this.hatDx = 0;
      this.prevX = x;
      this.prevT = t;
      return x;
    }
    const dt = Math.min(Math.max(t - this.prevT, 1e-6), 0.1);
    this.prevT = t;
    const dx = (x - this.prevX) / dt;
    this.prevX = x;
    const ad = alpha(dt, Math.max(dCutoff, 1e-6));
    this.hatDx += (dx - this.hatDx) * ad;
    const cutoff = Math.max(minCutoff, 1e-6) + Math.max(beta, 0) * Math.abs(this.hatDx);
    const a = alpha(dt, cutoff);
    this.hatX += (x - this.hatX) * a;
    return this.hatX;
  }
}

export class OneEuro3 {
  private readonly x = new OneEuroFilter();
  private readonly y = new OneEuroFilter();
  private readonly z = new OneEuroFilter();

  reset(): void {
    this.x.reset();
    this.y.reset();
    this.z.reset();
  }

  filter(
    px: number, py: number, pz: number, t: number,
    minCutoff: number, beta: number, dCutoff: number,
    out: { x: number; y: number; z: number },
  ): void {
    out.x = this.x.filter(px, t, minCutoff, beta, dCutoff);
    out.y = this.y.filter(py, t, minCutoff, beta, dCutoff);
    out.z = this.z.filter(pz, t, minCutoff, beta, dCutoff);
  }
}

/**
 * 1€ em um ângulo: desenrola em relação à última amostra (salto ±π → ∓π vira
 * um passo pequeno), filtra essa reta, e devolve em (−π, π].
 */
export class OneEuroAngle {
  private readonly inner = new OneEuroFilter();
  private unwrapped = 0;
  private primed = false;

  reset(): void {
    this.inner.reset();
    this.primed = false;
  }

  filter(theta: number, t: number, minCutoff: number, beta: number, dCutoff: number): number {
    if (!this.primed) {
      this.primed = true;
      this.unwrapped = theta;
      return wrapPi(this.inner.filter(theta, t, minCutoff, beta, dCutoff));
    }
    this.unwrapped += wrapPi(theta - this.unwrapped);
    return wrapPi(this.inner.filter(this.unwrapped, t, minCutoff, beta, dCutoff));
  }
}

function wrapPi(a: number): number {
  const tau = Math.PI * 2;
  let x = (a + Math.PI) % tau;
  if (x < 0) x += tau;
  return x - Math.PI;
}

function alpha(dt: number, cutoff: number): number {
  const r = 2 * Math.PI * cutoff * dt;
  return r / (r + 1);
}
