/*
 * SIMD hot path for SoftBody.step (eq. 1 + tet volume + eq. 2).
 * Same formulas as src/physics/softBody.ts; f32x4 over groups of 4 springs/tets.
 * Linear memory is supplied by the module; JS passes byte offsets as pointers.
 */
#include <stdint.h>
#include <wasm_simd128.h>

typedef uint8_t u8;
typedef uint32_t u32;

#define BLADDER 2
#define LEN_EPS 1e-12f
#define D2_EPS 1e-16f

static inline v128_t f4(float a, float b, float c, float d) { return wasm_f32x4_make(a, b, c, d); }
static inline v128_t add(v128_t a, v128_t b) { return wasm_f32x4_add(a, b); }
static inline v128_t sub(v128_t a, v128_t b) { return wasm_f32x4_sub(a, b); }
static inline v128_t mul(v128_t a, v128_t b) { return wasm_f32x4_mul(a, b); }
static inline v128_t divv(v128_t a, v128_t b) { return wasm_f32x4_div(a, b); }

static inline void organ_add(float *acc, u8 region, float fx, float fy, float fz) {
  if (region > BLADDER) return;
  const u32 o = (u32)region * 3u;
  acc[o] += fx;
  acc[o + 1] += fy;
  acc[o + 2] += fz;
}

static inline void scatter_spring(
    float *f, u32 a, u32 b,
    float fx, float fy, float fz,
    u8 ra, u8 rb, float *organAcc) {
  const u32 i = a * 3u, j = b * 3u;
  f[i] -= fx; f[i + 1] -= fy; f[i + 2] -= fz;
  f[j] += fx; f[j + 1] += fy; f[j + 2] += fz;
  if (ra != rb) {
    organ_add(organAcc, ra, -fx, -fy, -fz);
    organ_add(organAcc, rb, fx, fy, fz);
  }
}

/* Eq. 1, four springs. Matches springForce.ts (no FMA). */
static inline v128_t spring_force_x4(v128_t dl, v128_t l0, v128_t k1, v128_t k2, v128_t eps) {
  const v128_t x = wasm_f32x4_abs(dl);
  const v128_t xc = mul(eps, l0);
  const v128_t small = wasm_f32x4_le(x, xc);
  const v128_t dl2 = mul(dl, dl);
  const v128_t dl3 = mul(dl2, dl);
  const v128_t Fs = mul(add(mul(k1, dl), mul(k2, dl3)), l0);
  const v128_t xc2 = mul(xc, xc);
  const v128_t xc3 = mul(xc2, xc);
  const v128_t A = mul(add(mul(k1, xc), mul(k2, xc3)), l0);
  const v128_t B = mul(add(k1, mul(wasm_f32x4_splat(3.0f), mul(k2, xc2))), l0);
  const v128_t Fl = add(A, mul(B, sub(x, xc)));
  const v128_t signbit = wasm_f32x4_const_splat(-0.0f);
  const v128_t Fls = wasm_v128_or(wasm_f32x4_abs(Fl), wasm_v128_and(dl, signbit));
  return wasm_v128_bitselect(Fs, Fls, small);
}

static inline float spring_force_one(float dl, float l0, float k1, float k2, float eps) {
  const float x = __builtin_fabsf(dl);
  const float xc = eps * l0;
  if (x <= xc) return (k1 * dl + k2 * dl * dl * dl) * l0;
  const float a = (k1 * xc + k2 * xc * xc * xc) * l0;
  const float b = (k1 + 3.0f * k2 * xc * xc) * l0;
  return (dl < 0.0f ? -1.0f : 1.0f) * (a + b * (x - xc));
}

__attribute__((visibility("default"), export_name("spring_force")))
float spring_force(float dl, float l0, float k1, float k2, float eps) {
  return spring_force_one(dl, l0, k1, k2, eps);
}

static inline u32 spring_id(const u32 *list, int use_list, int i) {
  return use_list ? list[i] : (u32)i;
}

static void add_spring_one(
    float *x, float *f,
    const u32 *sa, const u32 *sb,
    const float *restLen, const float *k1, const float *k2, const float *epsC,
    const u8 *nodeRegion, float *organAcc, u32 s) {
  const u32 a = sa[s], b = sb[s];
  const u32 i = a * 3u, j = b * 3u;
  const float dx = x[i] - x[j], dy = x[i + 1] - x[j + 1], dz = x[i + 2] - x[j + 2];
  const float len2 = dx * dx + dy * dy + dz * dz;
  if (len2 < LEN_EPS * LEN_EPS) return;
  const float len = __builtin_sqrtf(len2);
  const float F = spring_force_one(len - restLen[s], restLen[s], k1[s], k2[s], epsC[s]) / len;
  scatter_spring(f, a, b, F * dx, F * dy, F * dz, nodeRegion[a], nodeRegion[b], organAcc);
}

__attribute__((visibility("default"), export_name("add_springs")))
void add_springs(
    float *x, float *f,
    const u32 *sa, const u32 *sb,
    const float *restLen, const float *k1, const float *k2, const float *epsC,
    const u8 *nodeRegion, float *organAcc,
    const u32 *list, int n, int use_list) {
  int i = 0;
  for (; i + 3 < n; i += 4) {
    const u32 s0 = spring_id(list, use_list, i);
    const u32 s1 = spring_id(list, use_list, i + 1);
    const u32 s2 = spring_id(list, use_list, i + 2);
    const u32 s3 = spring_id(list, use_list, i + 3);
    const u32 a0 = sa[s0], b0 = sb[s0], a1 = sa[s1], b1 = sb[s1];
    const u32 a2 = sa[s2], b2 = sb[s2], a3 = sa[s3], b3 = sb[s3];
    const u32 i0 = a0 * 3u, j0 = b0 * 3u, i1 = a1 * 3u, j1 = b1 * 3u;
    const u32 i2 = a2 * 3u, j2 = b2 * 3u, i3 = a3 * 3u, j3 = b3 * 3u;
    const v128_t dx = f4(x[i0] - x[j0], x[i1] - x[j1], x[i2] - x[j2], x[i3] - x[j3]);
    const v128_t dy = f4(x[i0 + 1] - x[j0 + 1], x[i1 + 1] - x[j1 + 1], x[i2 + 1] - x[j2 + 1], x[i3 + 1] - x[j3 + 1]);
    const v128_t dz = f4(x[i0 + 2] - x[j0 + 2], x[i1 + 2] - x[j1 + 2], x[i2 + 2] - x[j2 + 2], x[i3 + 2] - x[j3 + 2]);
    const v128_t len2 = add(add(mul(dx, dx), mul(dy, dy)), mul(dz, dz));
    const v128_t len = wasm_f32x4_sqrt(len2);
    const v128_t valid = wasm_f32x4_ge(len, wasm_f32x4_splat(LEN_EPS));
    const v128_t invlen = wasm_v128_bitselect(divv(wasm_f32x4_splat(1.0f), len), wasm_f32x4_splat(0.0f), valid);
    const v128_t l0 = f4(restLen[s0], restLen[s1], restLen[s2], restLen[s3]);
    const v128_t F = mul(
        spring_force_x4(sub(len, l0), l0,
            f4(k1[s0], k1[s1], k1[s2], k1[s3]),
            f4(k2[s0], k2[s1], k2[s2], k2[s3]),
            f4(epsC[s0], epsC[s1], epsC[s2], epsC[s3])),
        invlen);
    const v128_t fx = mul(F, dx), fy = mul(F, dy), fz = mul(F, dz);
    scatter_spring(f, a0, b0, wasm_f32x4_extract_lane(fx, 0), wasm_f32x4_extract_lane(fy, 0), wasm_f32x4_extract_lane(fz, 0), nodeRegion[a0], nodeRegion[b0], organAcc);
    scatter_spring(f, a1, b1, wasm_f32x4_extract_lane(fx, 1), wasm_f32x4_extract_lane(fy, 1), wasm_f32x4_extract_lane(fz, 1), nodeRegion[a1], nodeRegion[b1], organAcc);
    scatter_spring(f, a2, b2, wasm_f32x4_extract_lane(fx, 2), wasm_f32x4_extract_lane(fy, 2), wasm_f32x4_extract_lane(fz, 2), nodeRegion[a2], nodeRegion[b2], organAcc);
    scatter_spring(f, a3, b3, wasm_f32x4_extract_lane(fx, 3), wasm_f32x4_extract_lane(fy, 3), wasm_f32x4_extract_lane(fz, 3), nodeRegion[a3], nodeRegion[b3], organAcc);
  }
  for (; i < n; i++) add_spring_one(x, f, sa, sb, restLen, k1, k2, epsC, nodeRegion, organAcc, spring_id(list, use_list, i));
}

static inline float tet_volume(const float *x, u32 n0, u32 n1, u32 n2, u32 n3) {
  const u32 i0 = n0 * 3u, i1 = n1 * 3u, i2 = n2 * 3u, i3 = n3 * 3u;
  const float ax = x[i1] - x[i0], ay = x[i1 + 1] - x[i0 + 1], az = x[i1 + 2] - x[i0 + 2];
  const float bx = x[i2] - x[i0], by = x[i2 + 1] - x[i0 + 1], bz = x[i2 + 2] - x[i0 + 2];
  const float cx = x[i3] - x[i0], cy = x[i3 + 1] - x[i0 + 1], cz = x[i3 + 2] - x[i0 + 2];
  return (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0f;
}

static void add_tet_one(
    float *x, float *f, const u32 *tets, const float *tetRest, const float *tetKv,
    const u8 *tetRegion, const u8 *nodeRegion, float *organAcc, u32 t) {
  const float kv = tetKv[t];
  const u32 n0 = tets[t * 4u], n1 = tets[t * 4u + 1u], n2 = tets[t * 4u + 2u], n3 = tets[t * 4u + 3u];
  const u32 i0 = n0 * 3u, i1 = n1 * 3u, i2 = n2 * 3u, i3 = n3 * 3u;
  const float ax = x[i1] - x[i0], ay = x[i1 + 1] - x[i0 + 1], az = x[i1 + 2] - x[i0 + 2];
  const float bx = x[i2] - x[i0], by = x[i2 + 1] - x[i0 + 1], bz = x[i2 + 2] - x[i0 + 2];
  const float cx = x[i3] - x[i0], cy = x[i3 + 1] - x[i0 + 1], cz = x[i3 + 2] - x[i0 + 2];
  const float g1x = by * cz - bz * cy, g1y = bz * cx - bx * cz, g1z = bx * cy - by * cx;
  const float g2x = cy * az - cz * ay, g2y = cz * ax - cx * az, g2z = cx * ay - cy * ax;
  const float g3x = ay * bz - az * by, g3y = az * bx - ax * bz, g3z = ax * by - ay * bx;
  const float vol = (ax * g1x + ay * g1y + az * g1z) / 6.0f;
  const float s = (-kv * (vol - tetRest[t])) / tetRest[t] / 6.0f;
  const float f1x = s * g1x, f1y = s * g1y, f1z = s * g1z;
  const float f2x = s * g2x, f2y = s * g2y, f2z = s * g2z;
  const float f3x = s * g3x, f3y = s * g3y, f3z = s * g3z;
  const float f0x = -(f1x + f2x + f3x), f0y = -(f1y + f2y + f3y), f0z = -(f1z + f2z + f3z);
  f[i1] += f1x; f[i1 + 1] += f1y; f[i1 + 2] += f1z;
  f[i2] += f2x; f[i2 + 1] += f2y; f[i2 + 2] += f2z;
  f[i3] += f3x; f[i3 + 1] += f3y; f[i3 + 2] += f3z;
  f[i0] += f0x; f[i0 + 1] += f0y; f[i0 + 2] += f0z;
  if (tetRegion[t] > BLADDER) {
    organ_add(organAcc, nodeRegion[n0], f0x, f0y, f0z);
    organ_add(organAcc, nodeRegion[n1], f1x, f1y, f1z);
    organ_add(organAcc, nodeRegion[n2], f2x, f2y, f2z);
    organ_add(organAcc, nodeRegion[n3], f3x, f3y, f3z);
  }
}

#define TET_EDGE(t, n1, n0, c) (x[(n1) * 3u + (c)] - x[(n0) * 3u + (c)])

static void add_tet_quad(
    float *x, float *f, const u32 *tets, const float *tetRest, const float *tetKv,
    const u8 *tetRegion, const u8 *nodeRegion, float *organAcc,
    u32 t0, u32 t1, u32 t2, u32 t3) {
  const u32 n00 = tets[t0 * 4u], n01 = tets[t0 * 4u + 1u], n02 = tets[t0 * 4u + 2u], n03 = tets[t0 * 4u + 3u];
  const u32 n10 = tets[t1 * 4u], n11 = tets[t1 * 4u + 1u], n12 = tets[t1 * 4u + 2u], n13 = tets[t1 * 4u + 3u];
  const u32 n20 = tets[t2 * 4u], n21 = tets[t2 * 4u + 1u], n22 = tets[t2 * 4u + 2u], n23 = tets[t2 * 4u + 3u];
  const u32 n30 = tets[t3 * 4u], n31 = tets[t3 * 4u + 1u], n32 = tets[t3 * 4u + 2u], n33 = tets[t3 * 4u + 3u];
  const v128_t ax = f4(TET_EDGE(t0, n01, n00, 0), TET_EDGE(t1, n11, n10, 0), TET_EDGE(t2, n21, n20, 0), TET_EDGE(t3, n31, n30, 0));
  const v128_t ay = f4(TET_EDGE(t0, n01, n00, 1), TET_EDGE(t1, n11, n10, 1), TET_EDGE(t2, n21, n20, 1), TET_EDGE(t3, n31, n30, 1));
  const v128_t az = f4(TET_EDGE(t0, n01, n00, 2), TET_EDGE(t1, n11, n10, 2), TET_EDGE(t2, n21, n20, 2), TET_EDGE(t3, n31, n30, 2));
  const v128_t bx = f4(TET_EDGE(t0, n02, n00, 0), TET_EDGE(t1, n12, n10, 0), TET_EDGE(t2, n22, n20, 0), TET_EDGE(t3, n32, n30, 0));
  const v128_t by = f4(TET_EDGE(t0, n02, n00, 1), TET_EDGE(t1, n12, n10, 1), TET_EDGE(t2, n22, n20, 1), TET_EDGE(t3, n32, n30, 1));
  const v128_t bz = f4(TET_EDGE(t0, n02, n00, 2), TET_EDGE(t1, n12, n10, 2), TET_EDGE(t2, n22, n20, 2), TET_EDGE(t3, n32, n30, 2));
  const v128_t cx = f4(TET_EDGE(t0, n03, n00, 0), TET_EDGE(t1, n13, n10, 0), TET_EDGE(t2, n23, n20, 0), TET_EDGE(t3, n33, n30, 0));
  const v128_t cy = f4(TET_EDGE(t0, n03, n00, 1), TET_EDGE(t1, n13, n10, 1), TET_EDGE(t2, n23, n20, 1), TET_EDGE(t3, n33, n30, 1));
  const v128_t cz = f4(TET_EDGE(t0, n03, n00, 2), TET_EDGE(t1, n13, n10, 2), TET_EDGE(t2, n23, n20, 2), TET_EDGE(t3, n33, n30, 2));
  const v128_t g1x = sub(mul(by, cz), mul(bz, cy));
  const v128_t g1y = sub(mul(bz, cx), mul(bx, cz));
  const v128_t g1z = sub(mul(bx, cy), mul(by, cx));
  const v128_t g2x = sub(mul(cy, az), mul(cz, ay));
  const v128_t g2y = sub(mul(cz, ax), mul(cx, az));
  const v128_t g2z = sub(mul(cx, ay), mul(cy, ax));
  const v128_t g3x = sub(mul(ay, bz), mul(az, by));
  const v128_t g3y = sub(mul(az, bx), mul(ax, bz));
  const v128_t g3z = sub(mul(ax, by), mul(ay, bx));
  const v128_t vol = divv(add(add(mul(ax, g1x), mul(ay, g1y)), mul(az, g1z)), wasm_f32x4_splat(6.0f));
  const v128_t rest = f4(tetRest[t0], tetRest[t1], tetRest[t2], tetRest[t3]);
  const v128_t kv = f4(tetKv[t0], tetKv[t1], tetKv[t2], tetKv[t3]);
  const v128_t s = divv(divv(mul(wasm_f32x4_neg(kv), sub(vol, rest)), rest), wasm_f32x4_splat(6.0f));
  const v128_t f1x = mul(s, g1x), f1y = mul(s, g1y), f1z = mul(s, g1z);
  const v128_t f2x = mul(s, g2x), f2y = mul(s, g2y), f2z = mul(s, g2z);
  const v128_t f3x = mul(s, g3x), f3y = mul(s, g3y), f3z = mul(s, g3z);
  const v128_t f0x = wasm_f32x4_neg(add(add(f1x, f2x), f3x));
  const v128_t f0y = wasm_f32x4_neg(add(add(f1y, f2y), f3y));
  const v128_t f0z = wasm_f32x4_neg(add(add(f1z, f2z), f3z));

#define STORE_TET(lane, n0, n1, n2, n3, t) \
  do { \
    const u32 _i0 = (n0) * 3u, _i1 = (n1) * 3u, _i2 = (n2) * 3u, _i3 = (n3) * 3u; \
    const float _f1x = wasm_f32x4_extract_lane(f1x, lane); \
    const float _f1y = wasm_f32x4_extract_lane(f1y, lane); \
    const float _f1z = wasm_f32x4_extract_lane(f1z, lane); \
    const float _f2x = wasm_f32x4_extract_lane(f2x, lane); \
    const float _f2y = wasm_f32x4_extract_lane(f2y, lane); \
    const float _f2z = wasm_f32x4_extract_lane(f2z, lane); \
    const float _f3x = wasm_f32x4_extract_lane(f3x, lane); \
    const float _f3y = wasm_f32x4_extract_lane(f3y, lane); \
    const float _f3z = wasm_f32x4_extract_lane(f3z, lane); \
    const float _f0x = wasm_f32x4_extract_lane(f0x, lane); \
    const float _f0y = wasm_f32x4_extract_lane(f0y, lane); \
    const float _f0z = wasm_f32x4_extract_lane(f0z, lane); \
    f[_i1] += _f1x; f[_i1 + 1] += _f1y; f[_i1 + 2] += _f1z; \
    f[_i2] += _f2x; f[_i2 + 1] += _f2y; f[_i2 + 2] += _f2z; \
    f[_i3] += _f3x; f[_i3 + 1] += _f3y; f[_i3 + 2] += _f3z; \
    f[_i0] += _f0x; f[_i0 + 1] += _f0y; f[_i0 + 2] += _f0z; \
    if (tetRegion[t] > BLADDER) { \
      organ_add(organAcc, nodeRegion[n0], _f0x, _f0y, _f0z); \
      organ_add(organAcc, nodeRegion[n1], _f1x, _f1y, _f1z); \
      organ_add(organAcc, nodeRegion[n2], _f2x, _f2y, _f2z); \
      organ_add(organAcc, nodeRegion[n3], _f3x, _f3y, _f3z); \
    } \
  } while (0)

  STORE_TET(0, n00, n01, n02, n03, t0);
  STORE_TET(1, n10, n11, n12, n13, t1);
  STORE_TET(2, n20, n21, n22, n23, t2);
  STORE_TET(3, n30, n31, n32, n33, t3);
#undef STORE_TET
}

#undef TET_EDGE

__attribute__((visibility("default"), export_name("add_tets")))
void add_tets(
    float *x, float *f,
    const u32 *tets, const float *tetRest, const float *tetKv,
    const u8 *tetRegion, const u8 *nodeRegion, float *organAcc,
    const u32 *list, int n, int use_list) {
  int i = 0;
  for (; i + 3 < n; i += 4) {
    add_tet_quad(x, f, tets, tetRest, tetKv, tetRegion, nodeRegion, organAcc,
        spring_id(list, use_list, i),
        spring_id(list, use_list, i + 1),
        spring_id(list, use_list, i + 2),
        spring_id(list, use_list, i + 3));
  }
  for (; i < n; i++) {
    add_tet_one(x, f, tets, tetRest, tetKv, tetRegion, nodeRegion, organAcc, spring_id(list, use_list, i));
  }
}

__attribute__((visibility("default"), export_name("add_support")))
void add_support(
    float *x, float *xRest, float *f, const float *ks,
    const u8 *active, int all_active, int n) {
  for (int k = 0; k < n; k++) {
    if (!all_active && !active[k]) continue;
    const float ksk = ks[k];
    if (ksk == 0.0f) continue;
    const u32 o = (u32)k * 3u;
    f[o] -= ksk * (x[o] - xRest[o]);
    f[o + 1] -= ksk * (x[o + 1] - xRest[o + 1]);
    f[o + 2] -= ksk * (x[o + 2] - xRest[o + 2]);
  }
}

__attribute__((visibility("default"), export_name("integrate")))
void integrate(
    float *x, float *v, float *f, const float *xRest,
    const float *mass, const float *damp,
    const u8 *fixed, const u8 *inBox, const u8 *active, const u8 *hanging,
    int clip_enabled, int all_active, float dt, int n) {
  for (int k = 0; k < n; k++) {
    const u32 o = (u32)k * 3u;
    const int pinned = fixed[k] || (clip_enabled && !inBox[k]);
    if (pinned || hanging[k] || (!all_active && !active[k])) {
      v[o] = v[o + 1] = v[o + 2] = 0.0f;
      if (pinned) {
        x[o] = xRest[o];
        x[o + 1] = xRest[o + 1];
        x[o + 2] = xRest[o + 2];
      }
      continue;
    }
    const float invM = dt / mass[k];
    const float denom = 1.0f + damp[k] * invM;
    /* xyz is 12 bytes; do not f32x4-store (that would clobber the next node). */
    const v128_t inv = wasm_f32x4_splat(invM);
    const v128_t den = wasm_f32x4_splat(denom);
    const v128_t dtv = wasm_f32x4_splat(dt);
    const v128_t vv0 = f4(v[o], v[o + 1], v[o + 2], 0.0f);
    const v128_t ff = f4(f[o], f[o + 1], f[o + 2], 0.0f);
    const v128_t vv = divv(add(vv0, mul(ff, inv)), den);
    const v128_t xx = f4(x[o], x[o + 1], x[o + 2], 0.0f);
    const v128_t xn = add(xx, mul(dtv, vv));
    v[o] = wasm_f32x4_extract_lane(vv, 0);
    v[o + 1] = wasm_f32x4_extract_lane(vv, 1);
    v[o + 2] = wasm_f32x4_extract_lane(vv, 2);
    x[o] = wasm_f32x4_extract_lane(xn, 0);
    x[o + 1] = wasm_f32x4_extract_lane(xn, 1);
    x[o + 2] = wasm_f32x4_extract_lane(xn, 2);
  }
}

__attribute__((visibility("default"), export_name("compact_springs")))
int compact_springs(const u32 *a, const u32 *b, const u8 *active, u32 *out, int n) {
  int m = 0;
  for (int s = 0; s < n; s++) {
    if (active[a[s]] | active[b[s]]) out[m++] = (u32)s;
  }
  return m;
}

__attribute__((visibility("default"), export_name("compact_tets")))
int compact_tets(const u32 *tets, const u8 *active, u32 *out, int n) {
  int m = 0;
  for (int t = 0; t < n; t++) {
    const u32 o = (u32)t * 4u;
    if (active[tets[o]] | active[tets[o + 1]] | active[tets[o + 2]] | active[tets[o + 3]])
      out[m++] = (u32)t;
  }
  return m;
}

__attribute__((visibility("default"), export_name("commit_organ_force")))
void commit_organ_force(const float *acc, float *out) {
  for (int r = 0; r <= BLADDER; r++) {
    const u32 o = (u32)r * 3u;
    out[r] = __builtin_sqrtf(acc[o] * acc[o] + acc[o + 1] * acc[o + 1] + acc[o + 2] * acc[o + 2]);
  }
}

__attribute__((visibility("default"), export_name("zero_f32")))
void zero_f32(float *p, int n) {
  for (int i = 0; i < n; i++) p[i] = 0.0f;
}

__attribute__((visibility("default"), export_name("bladder_volume")))
float bladder_volume(const float *x, const u32 *tets, const u8 *tetRegion, int n_tets) {
  float vol = 0.0f;
  for (int t = 0; t < n_tets; t++) {
    if (tetRegion[t] != BLADDER) continue;
    vol += tet_volume(x, tets[t * 4], tets[t * 4 + 1], tets[t * 4 + 2], tets[t * 4 + 3]);
  }
  return vol;
}

static inline int is_body_face(const u32 *faces, const float *xRest, float cut, int t) {
  return xRest[faces[t] * 3u + 1u] <= cut
      && xRest[faces[t + 1] * 3u + 1u] <= cut
      && xRest[faces[t + 2] * 3u + 1u] <= cut;
}

__attribute__((visibility("default"), export_name("body_area")))
float body_area(const float *x, const u32 *faces, const float *xRest, float cut, int n_faces) {
  float area = 0.0f;
  for (int t = 0; t < n_faces; t += 3) {
    if (!is_body_face(faces, xRest, cut, t)) continue;
    const u32 a = faces[t] * 3u, b = faces[t + 1] * 3u, c = faces[t + 2] * 3u;
    const float ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
    const float vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
    const float nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    area += 0.5f * __builtin_sqrtf(nx * nx + ny * ny + nz * nz);
  }
  return area;
}

__attribute__((visibility("default"), export_name("add_body_faces")))
void add_body_faces(
    float *x, float *f, const u32 *faces, const float *xRest,
    float cut, float P, int n_faces) {
  const float s = P / 6.0f;
  for (int t = 0; t < n_faces; t += 3) {
    if (!is_body_face(faces, xRest, cut, t)) continue;
    const u32 a = faces[t] * 3u, b = faces[t + 1] * 3u, c = faces[t + 2] * 3u;
    const float ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
    const float vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
    const float fx = s * (uy * vz - uz * vy), fy = s * (uz * vx - ux * vz), fz = s * (ux * vy - uy * vx);
    f[a] += fx; f[a + 1] += fy; f[a + 2] += fz;
    f[b] += fx; f[b + 1] += fy; f[b + 2] += fz;
    f[c] += fx; f[c + 1] += fy; f[c + 2] += fz;
  }
}

/* Ericson, Real-Time Collision Detection, 5.1.5 — same as closestOnTriangle in TS. */
static void closest_on_triangle(
    const float *x, u32 a, u32 b, u32 c,
    float px, float py, float pz, float *out) {
  const float abx = x[b] - x[a], aby = x[b + 1] - x[a + 1], abz = x[b + 2] - x[a + 2];
  const float acx = x[c] - x[a], acy = x[c + 1] - x[a + 1], acz = x[c + 2] - x[a + 2];
  const float apx = px - x[a], apy = py - x[a + 1], apz = pz - x[a + 2];
  const float d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0.0f && d2 <= 0.0f) { out[0] = 1.0f; out[1] = 0.0f; out[2] = 0.0f; return; }
  const float bpx = px - x[b], bpy = py - x[b + 1], bpz = pz - x[b + 2];
  const float d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0.0f && d4 <= d3) { out[0] = 0.0f; out[1] = 1.0f; out[2] = 0.0f; return; }
  const float vc = d1 * d4 - d3 * d2;
  if (vc <= 0.0f && d1 >= 0.0f && d3 <= 0.0f) {
    const float v = d1 / (d1 - d3);
    out[0] = 1.0f - v; out[1] = v; out[2] = 0.0f;
    return;
  }
  const float cpx = px - x[c], cpy = py - x[c + 1], cpz = pz - x[c + 2];
  const float d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0.0f && d5 <= d6) { out[0] = 0.0f; out[1] = 0.0f; out[2] = 1.0f; return; }
  const float vb = d5 * d2 - d1 * d6;
  if (vb <= 0.0f && d2 >= 0.0f && d6 <= 0.0f) {
    const float w = d2 / (d2 - d6);
    out[0] = 1.0f - w; out[1] = 0.0f; out[2] = w;
    return;
  }
  const float va = d3 * d6 - d5 * d4;
  if (va <= 0.0f && d4 - d3 >= 0.0f && d5 - d6 >= 0.0f) {
    const float w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out[0] = 0.0f; out[1] = 1.0f - w; out[2] = w;
    return;
  }
  const float denom = 1.0f / (va + vb + vc);
  const float v = vb * denom, w = vc * denom;
  out[0] = 1.0f - v - w; out[1] = v; out[2] = w;
}

__attribute__((visibility("default"), export_name("add_probe")))
void add_probe(
    float *x, float *f, const u32 *faces, int n_faces,
    float cx, float cy, float cz, float radius, float kc, float cull,
    float *reaction) {
  reaction[0] = reaction[1] = reaction[2] = 0.0f;
  const float r2 = radius * radius;
  float w[3];
  for (int t = 0; t < n_faces; t += 3) {
    const u32 a = faces[t] * 3u, b = faces[t + 1] * 3u, c = faces[t + 2] * 3u;
    const float ex = x[a] - cx, ey = x[a + 1] - cy, ez = x[a + 2] - cz;
    if (ex * ex + ey * ey + ez * ez > cull) continue;
    const float ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2];
    const float vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2];
    const float nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * -ex + ny * -ey + nz * -ez <= 0.0f) continue;
    closest_on_triangle(x, a, b, c, cx, cy, cz, w);
    const float px = w[0] * x[a] + w[1] * x[b] + w[2] * x[c];
    const float py = w[0] * x[a + 1] + w[1] * x[b + 1] + w[2] * x[c + 1];
    const float pz = w[0] * x[a + 2] + w[1] * x[b + 2] + w[2] * x[c + 2];
    const float dx = px - cx, dy = py - cy, dz = pz - cz;
    const float d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= r2 || d2 < D2_EPS) continue;
    const float d = __builtin_sqrtf(d2);
    const float push = (kc * (radius - d)) / d;
    const float fx = push * dx, fy = push * dy, fz = push * dz;
    f[a] += w[0] * fx; f[a + 1] += w[0] * fy; f[a + 2] += w[0] * fz;
    f[b] += w[1] * fx; f[b + 1] += w[1] * fy; f[b + 2] += w[1] * fz;
    f[c] += w[2] * fx; f[c + 1] += w[2] * fy; f[c + 2] += w[2] * fz;
    reaction[0] -= fx; reaction[1] -= fy; reaction[2] -= fz;
  }
}
