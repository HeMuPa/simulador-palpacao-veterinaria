import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HandSkin, chiralityScore, type HandRig } from '../src/app/handSkin';
import { pinTip, type P3 } from '../src/app/handPlace';

const rig = JSON.parse(fs.readFileSync('public/assets/hand.json', 'utf8')) as HandRig;
const rest: P3[] = rig.rest.map(([x, y, z]) => ({ x, y, z }));
const restPos = (i: number): P3 => ({ x: rig.positions[i * 3], y: rig.positions[i * 3 + 1], z: rig.positions[i * 3 + 2] });
const nVerts = rig.positions.length / 3;
const dist = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const out = (skin: HandSkin, i: number): P3 => ({ x: skin.positions[i * 3], y: skin.positions[i * 3 + 1], z: skin.positions[i * 3 + 2] });

/** Rotação em torno de um eixo unitário (Rodrigues). */
function rot(p: P3, axis: P3, ang: number): P3 {
  const c = Math.cos(ang), s = Math.sin(ang), d = p.x * axis.x + p.y * axis.y + p.z * axis.z;
  const cx = axis.y * p.z - axis.z * p.y, cy = axis.z * p.x - axis.x * p.z, cz = axis.x * p.y - axis.y * p.x;
  return { x: p.x * c + cx * s + axis.x * d * (1 - c), y: p.y * c + cy * s + axis.y * d * (1 - c), z: p.z * c + cz * s + axis.z * d * (1 - c) };
}
const AXIS = (() => { const v = { x: 0.3, y: 0.8, z: -0.5 }; const l = Math.hypot(v.x, v.y, v.z); return { x: v.x / l, y: v.y / l, z: v.z / l }; })();
const rigid = (p: P3): P3 => { const r = rot(p, AXIS, 1.1); return { x: 0.17 * r.x + 0.4, y: 0.17 * r.y - 0.2, z: 0.17 * r.z + 1.5 }; };

describe('HandSkin', () => {
  it('com os pontos em repouso a pele fica igual à malha original', () => {
    const skin = new HandSkin(rig, false);
    skin.update(rest);
    for (let i = 0; i < nVerts; i += 7) expect(dist(out(skin, i), restPos(i))).toBeLessThan(1e-5);
  });

  it('mão girada, escalada e deslocada: a pele acompanha como corpo rígido', () => {
    const skin = new HandSkin(rig, false);
    skin.update(rest.map(rigid));
    for (let i = 0; i < nVerts; i += 7) expect(dist(out(skin, i), rigid(restPos(i)))).toBeLessThan(1e-5);
  });

  it('dobrar o indicador mexe o indicador e deixa o médio e o mínimo no lugar', () => {
    const skin = new HandSkin(rig, false);
    // dobra 70° na base do indicador, em torno do eixo dos nós
    const lateral = { x: rest[17].x - rest[5].x, y: rest[17].y - rest[5].y, z: rest[17].z - rest[5].z };
    const l = Math.hypot(lateral.x, lateral.y, lateral.z);
    const ax = { x: lateral.x / l, y: lateral.y / l, z: lateral.z / l };
    const bent = rest.map((p, i) => {
      if (![6, 7, 8].includes(i)) return p;
      const r = rot({ x: p.x - rest[5].x, y: p.y - rest[5].y, z: p.z - rest[5].z }, ax, 70 * Math.PI / 180);
      return { x: r.x + rest[5].x, y: r.y + rest[5].y, z: r.z + rest[5].z };
    });
    skin.update(bent);
    const nearest = (target: P3) => {
      let best = 0, bd = Infinity;
      for (let i = 0; i < nVerts; i++) { const d = dist(restPos(i), target); if (d < bd) { bd = d; best = i; } }
      return best;
    };
    const indexTip = nearest(rest[8]), middleTip = nearest(rest[12]), pinkyMid = nearest(rest[19]);
    expect(dist(out(skin, indexTip), restPos(indexTip))).toBeGreaterThan(0.3);
    // a ponta da pele do indicador acompanha o ponto 8 dobrado
    expect(dist(out(skin, indexTip), bent[8])).toBeLessThan(dist(restPos(indexTip), rest[8]) + 0.02);
    expect(dist(out(skin, middleTip), restPos(middleTip))).toBeLessThan(1e-5);
    expect(dist(out(skin, pinkyMid), restPos(pinkyMid))).toBeLessThan(1e-5);
  });

  it('falange mais longa na mão real: a ponta da pele vai até o ponto da ponta', () => {
    const skin = new HandSkin(rig, false);
    const longer = rest.map((p, i) => (i === 8 ? { x: p.x, y: p.y, z: p.z + 0.1 } : p));
    skin.update(longer);
    let best = 0, bd = Infinity;
    for (let i = 0; i < nVerts; i++) { const d = dist(restPos(i), rest[8]); if (d < bd) { bd = d; best = i; } }
    expect(out(skin, best).z).toBeGreaterThan(restPos(best).z + 0.05);
  });

  it('espelhada vira mão esquerda: x invertido e triângulos na ordem oposta', () => {
    const left = new HandSkin(rig, true);
    expect(left.hand).toBe('left');
    left.update(rest.map((p) => ({ x: -p.x, y: p.y, z: p.z })));
    for (let i = 0; i < nVerts; i += 7) {
      const r = restPos(i);
      expect(dist(out(left, i), { x: -r.x, y: r.y, z: r.z })).toBeLessThan(1e-5);
    }
    expect([left.indices[0], left.indices[1], left.indices[2]]).toEqual([rig.indices[0], rig.indices[2], rig.indices[1]]);
  });
});

describe('HandSkin.retarget (proporções da malha, ângulos da mão real)', () => {
  const segLen = (p: P3[], a: number, b: number) => dist(p[a], p[b]);
  const CHAIN_SEGS = [[1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [7, 8], [9, 10], [10, 11], [11, 12], [13, 14], [14, 15], [15, 16], [17, 18], [18, 19], [19, 20]];

  it('a malha em repouso volta igual; girada e escalada, idem (só some o desvio lateral mínimo das juntas)', () => {
    const skin = new HandSkin(rig, false), out: P3[] = [];
    skin.retarget(rest, out);
    out.forEach((p, i) => expect(dist(p, rest[i])).toBeLessThan(0.008)); // ~1 mm em escala real
    skin.retarget(rest.map(rigid), out);
    out.forEach((p, i) => expect(dist(p, rigid(rest[i]))).toBeLessThan(0.008 * 0.17));
  });

  it('após retarget a ponta da malha não coincide com o marco 8; pinTip alinha', () => {
    const skin = new HandSkin(rig, false), out: P3[] = [];
    const mp = rest.map((p) => ({ ...p }));
    for (const c of [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]])
      for (let k = 1; k < 4; k++) {
        const d = { x: rest[c[k]].x - rest[c[k - 1]].x, y: rest[c[k]].y - rest[c[k - 1]].y, z: rest[c[k]].z - rest[c[k - 1]].z };
        mp[c[k]] = { x: mp[c[k - 1]].x + d.x * 0.75, y: mp[c[k - 1]].y + d.y * 0.75, z: mp[c[k - 1]].z + d.z * 0.75 };
      }
    const target = mp[8];
    skin.retarget(mp, out);
    expect(dist(out[8], target)).toBeGreaterThan(0.01);
    pinTip(out, target);
    expect(dist(out[8], target)).toBeLessThan(1e-9);
  });

  it('dedos com proporções do MediaPipe (mais curtos): mantém o comprimento da malha e a direção real', () => {
    const skin = new HandSkin(rig, false), out: P3[] = [];
    // dedos 25 % mais curtos, mesma palma
    const mp = rest.map((p) => ({ ...p }));
    for (const c of [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]])
      for (let k = 1; k < 4; k++) {
        const d = { x: rest[c[k]].x - rest[c[k - 1]].x, y: rest[c[k]].y - rest[c[k - 1]].y, z: rest[c[k]].z - rest[c[k - 1]].z };
        mp[c[k]] = { x: mp[c[k - 1]].x + d.x * 0.75, y: mp[c[k - 1]].y + d.y * 0.75, z: mp[c[k - 1]].z + d.z * 0.75 };
      }
    skin.retarget(mp, out);
    for (const [a, b] of CHAIN_SEGS) {
      expect(segLen(out, a, b)).toBeCloseTo(segLen(rest, a, b), 9);
      const dIn = { x: mp[b].x - mp[a].x, y: mp[b].y - mp[a].y, z: mp[b].z - mp[a].z };
      const dOut = { x: out[b].x - out[a].x, y: out[b].y - out[a].y, z: out[b].z - out[a].z };
      const cos = (dIn.x * dOut.x + dIn.y * dOut.y + dIn.z * dOut.z) / (Math.hypot(dIn.x, dIn.y, dIn.z) * Math.hypot(dOut.x, dOut.y, dOut.z));
      expect(cos).toBeGreaterThan(0.9995);
    }
  });
});

describe('HandSkin.retarget: limites anatômicos', () => {
  const unit = (a: P3, b: P3) => { const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }; const l = Math.hypot(d.x, d.y, d.z); return { x: d.x / l, y: d.y / l, z: d.z / l }; };
  const angle = (u: P3, v: P3) => Math.acos(Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y + u.z * v.z))) * 180 / Math.PI;
  const lateral = unit(rest[5], rest[17]);
  /** gira os pontos `ids` em torno de `pivot` (eixo unitário, graus) */
  const turn = (pts: P3[], ids: number[], pivot: P3, axis: P3, deg: number) => pts.map((p, i) => {
    if (!ids.includes(i)) return p;
    const r = rot({ x: p.x - pivot.x, y: p.y - pivot.y, z: p.z - pivot.z }, axis, deg * Math.PI / 180);
    return { x: r.x + pivot.x, y: r.y + pivot.y, z: r.z + pivot.z };
  });

  it('junta do meio entortada 40° para o lado: o dedo segue reto (≤ 8° de desvio)', () => {
    const dir = unit(rest[5], rest[6]);
    // eixo perpendicular ao dedo e ao eixo dos nós: girar em torno dele entorta para o lado
    const side = { x: dir.y * lateral.z - dir.z * lateral.y, y: dir.z * lateral.x - dir.x * lateral.z, z: dir.x * lateral.y - dir.y * lateral.x };
    const l = Math.hypot(side.x, side.y, side.z); const ax = { x: side.x / l, y: side.y / l, z: side.z / l };
    const bent = turn(rest, [7, 8], rest[6], ax, 40);
    const out: P3[] = [];
    new HandSkin(rig, false).retarget(bent, out);
    expect(angle(unit(out[6], out[7]), unit(rest[6], rest[7]))).toBeLessThan(9);
  });

  it('ponta dobrada sozinha 60° (para frente ou para trás): acompanha a junta do meio (≤ 2/3·PIP + 15°)', () => {
    const pipRest = angle(unit(rest[5], rest[6]), unit(rest[6], rest[7]));
    const skin = new HandSkin(rig, false);
    for (const deg of [60, -60]) {
      const out: P3[] = [];
      skin.retarget(turn(rest, [8], rest[7], lateral, deg), out);
      expect(angle(unit(out[6], out[7]), unit(out[7], out[8]))).toBeLessThan((2 / 3) * pipRest + 15 + 0.5);
    }
  });

  it('mão fechada (todas as juntas dobradas para a palma): a malha fecha também', () => {
    const palmDir = (() => { const a = unit(rest[0], rest[9]); const c = { x: lateral.y * a.z - lateral.z * a.y, y: lateral.z * a.x - lateral.x * a.z, z: lateral.x * a.y - lateral.y * a.x }; const l = Math.hypot(c.x, c.y, c.z); return { x: c.x / l, y: c.y / l, z: c.z / l }; })();
    // dobra cada dedo 70° na base, 90° no meio, 60° na ponta, para o lado da palma (direção da curvatura de repouso)
    const curlSign = Math.sign([[5, 8], [9, 12]].reduce((acc, [m, t]) => acc + (rest[t].x - rest[m].x) * palmDir.x + (rest[t].y - rest[m].y) * palmDir.y + (rest[t].z - rest[m].z) * palmDir.z, 0));
    let fist = rest.map((p) => ({ ...p }));
    for (const c of [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]])
      [70, 90, 60].forEach((deg, k) => { fist = turn(fist, c.slice(k + 1), fist[c[k]], lateral, -curlSign * deg); });
    const out: P3[] = [];
    new HandSkin(rig, false).retarget(fist, out);
    // a ponta do médio vai para perto da palma (bem mais perto do punho do que em repouso)
    expect(dist(out[12], out[0])).toBeLessThan(0.7 * dist(rest[12], rest[0]));
    const pip = angle(unit(out[9], out[10]), unit(out[10], out[11]));
    expect(pip).toBeGreaterThan(60);
  });

  it('base do dedo aberta 60° para o lado: limitada a ±25° do repouso', () => {
    const palmNormal = (() => { const a = unit(rest[0], rest[9]); const c = { x: a.y * lateral.z - a.z * lateral.y, y: a.z * lateral.x - a.x * lateral.z, z: a.x * lateral.y - a.y * lateral.x }; const l = Math.hypot(c.x, c.y, c.z); return { x: c.x / l, y: c.y / l, z: c.z / l }; })();
    const spread = turn(rest, [18, 19, 20], rest[17], palmNormal, 60);
    const out: P3[] = [];
    new HandSkin(rig, false).retarget(spread, out);
    // abertura = ângulo com o plano perpendicular ao eixo dos nós (ortogonalizado como no código)
    const up = unit(rest[0], rest[9]);
    const k = lateral.x * up.x + lateral.y * up.y + lateral.z * up.z;
    const latPerp = unit({ x: 0, y: 0, z: 0 }, { x: lateral.x - k * up.x, y: lateral.y - k * up.y, z: lateral.z - k * up.z });
    const spreadOf = (a: P3, b: P3) => { const d = unit(a, b); return Math.asin(d.x * latPerp.x + d.y * latPerp.y + d.z * latPerp.z) * 180 / Math.PI; };
    expect(Math.abs(spreadOf(out[17], out[18]) - spreadOf(rest[17], rest[18]))).toBeLessThan(25.01);
    expect(Math.abs(spreadOf(spread[17], spread[18]) - spreadOf(rest[17], rest[18]))).toBeGreaterThan(40);
  });
});

describe('chiralityScore', () => {
  it('a malha (mão direita, dedos levemente curvados) dá direita; espelhada, esquerda', () => {
    expect(chiralityScore(rest)).toBeGreaterThan(0.1);
    expect(chiralityScore(rest.map((p) => ({ x: -p.x, y: p.y, z: p.z })))).toBeLessThan(-0.1);
  });

  it('girar a mão não muda a lateralidade', () => {
    expect(chiralityScore(rest.map(rigid))).toBeCloseTo(chiralityScore(rest), 6);
  });
});
