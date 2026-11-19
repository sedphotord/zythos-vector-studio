/**
 * Low-Resolution Artwork Restoration
 * ----------------------------------
 * Small or heavily compressed logos (≈ < 900 px, JPEG/WebP artifacts) break the
 * vectorizer because anti-aliased edge pixels and compression ringing look like
 * "real" colors: K-Means turns them into halo layers and the tiny pixel grid
 * produces staircase contours.
 *
 * This stage rebuilds a clean, high-resolution, flat-color version of the artwork
 * so the rest of the engine sees the same kind of input it handles perfectly in HD:
 *
 *  1. Palette from flat interiors only (OKLab with toe-corrected lightness, K-Means +
 *     merge + removal of colors that are just blends of two others), so edge blends
 *     and JPEG noise never become colors. Colors without a flat interior (thin
 *     strokes) are recovered one at a time, most extreme first, from pixels the
 *     current palette cannot explain.
 *  2. Mixture model per pixel: every edge pixel is either a pure palette color or a
 *     linear blend A·t + B·(1−t) of two colors present in its neighborhood (flat
 *     pixels are always pure). This removes halos, chroma bleeding and ringing.
 *  3. Thin-feature preservation: 1-px strokes are lifted just enough to survive the
 *     low-pass reconstruction as continuous thin shapes.
 *  4. Smooth super-resolution of the coverage fields (cubic B-spline, up to 12×) +
 *     argmax, rendered with a ~1 px analytic anti-aliased ramp. The resulting label
 *     map and pure palette are handed straight to the tracer.
 *
 * Benchmark (dev-tests/harness.html): vs. the previous pipeline, mean error on 64–800 px
 * JPEG logos dropped 25–85% with no regressions, and it beats local ESRGAN on logos
 * while running ~20–40× faster.
 */

import { createCanvas, get2d, type AnyCanvas } from './canvas';

/** Up to this size the restoration also super-resolves (≥ 2×); above it, it cleans at 1×. */
export const LOW_RES_RESTORE_MAX_DIM = 880;
const TARGET_MAX_DIM = 1760;
const MAX_SCALE = 12;
export const STANDARD_WORK_DIM = 2400;
const RESTORE_MAX_WORK_DIM = 3200;
const RESTORE_MAX_WORK_PIXELS = 5_760_000;

/** Bound the working buffers while keeping more samples for fine details in large artwork. */
export function artworkWorkingScale(width: number, height: number): number {
  return Math.min(1, RESTORE_MAX_WORK_DIM / Math.max(width, height),
    Math.sqrt(RESTORE_MAX_WORK_PIXELS / (width * height)));
}
/** Palette cap when the user asks for automatic colors (`maxColors <= 0`). */
const AUTO_MAX_COLORS = 64;

export interface LowResRestoreOptions {
  preserveNativeResolution?: boolean;
  maxColors: number;
  monochrome: boolean;
}

export interface LowResRestoreResult {
  /** Clean flat-color artwork at `scale`× the source size, with ~1 px analytic anti-aliasing. */
  canvas: AnyCanvas;
  scale: number;
  /** Pure colors of the artwork (sRGB). */
  palette: [number, number, number][];
  /** Per-pixel palette index of `canvas` (−1 = transparent). */
  labels: Int32Array;
  /** Samples before palette reconstruction, available when the working grid was kept at 1×. */
  sourcePixels?: Uint8ClampedArray;
}

// ---------- OKLab helpers (self-contained to avoid circular imports) ----------

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function toOklab(r: number, g: number, b: number, out: Float32Array, o: number): void {
  const lr = SRGB_TO_LINEAR[r];
  const lg = SRGB_TO_LINEAR[g];
  const lb = SRGB_TO_LINEAR[b];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  out[o] = toe(0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s);
  out[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

// Ottosson's "toe" remaps OKLab L so dark tones get perceptually uniform spacing
// (raw cube-root L exaggerates JPEG noise near black into separate "colors").
const TOE_K1 = 0.206;
const TOE_K2 = 0.03;
const TOE_K3 = (1 + TOE_K1) / (1 + TOE_K2);
function toe(x: number): number {
  const t = TOE_K3 * x - TOE_K1;
  return 0.5 * (t + Math.sqrt(t * t + 4 * TOE_K2 * TOE_K3 * x));
}
function toeInv(x: number): number {
  return (x * x + TOE_K1 * x) / (TOE_K3 * (x + TOE_K2));
}

function linToSrgb(c: number): number {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}

function fromOklab(Lr: number, a: number, b: number): [number, number, number] {
  const L = toeInv(Lr);
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    linToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Palette estimation ----------

const BLEND_INTERIOR_MAX = 0.22;

interface Cluster {
  L: number;
  a: number;
  b: number;
  n: number;
}

function kmeans(samples: Float32Array, count: number, k: number, seed: number): Cluster[] {
  if (count === 0) return [];
  k = Math.max(1, Math.min(k, count));
  const rand = mulberry32(seed);
  const cent = new Float32Array(k * 3);

  // K-Means++ seeding (deterministic PRNG)
  const first = Math.floor(rand() * count);
  cent[0] = samples[first * 3];
  cent[1] = samples[first * 3 + 1];
  cent[2] = samples[first * 3 + 2];
  const dmin = new Float32Array(count).fill(Infinity);
  let chosen = 1;
  for (; chosen < k; chosen++) {
    const cL = cent[(chosen - 1) * 3];
    const cA = cent[(chosen - 1) * 3 + 1];
    const cB = cent[(chosen - 1) * 3 + 2];
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const dL = samples[i * 3] - cL;
      const dA = samples[i * 3 + 1] - cA;
      const dB = samples[i * 3 + 2] - cB;
      const d = dL * dL + dA * dA + dB * dB;
      if (d < dmin[i]) dmin[i] = d;
      sum += dmin[i];
    }
    if (sum <= 1e-9) break;
    let target = rand() * sum;
    let pick = count - 1;
    for (let i = 0; i < count; i++) {
      target -= dmin[i];
      if (target <= 0) {
        pick = i;
        break;
      }
    }
    cent[chosen * 3] = samples[pick * 3];
    cent[chosen * 3 + 1] = samples[pick * 3 + 1];
    cent[chosen * 3 + 2] = samples[pick * 3 + 2];
  }
  k = chosen;

  const assign = new Int32Array(count);
  const sums = new Float64Array(k * 4);
  for (let iter = 0; iter < 14; iter++) {
    sums.fill(0);
    let changed = 0;
    for (let i = 0; i < count; i++) {
      const L = samples[i * 3];
      const A = samples[i * 3 + 1];
      const B = samples[i * 3 + 2];
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const dL = L - cent[c * 3];
        const dA = A - cent[c * 3 + 1];
        const dB = B - cent[c * 3 + 2];
        const d = dL * dL + dA * dA + dB * dB;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (assign[i] !== best) changed++;
      assign[i] = best;
      sums[best * 4] += L;
      sums[best * 4 + 1] += A;
      sums[best * 4 + 2] += B;
      sums[best * 4 + 3] += 1;
    }
    for (let c = 0; c < k; c++) {
      const n = sums[c * 4 + 3];
      if (n > 0) {
        cent[c * 3] = sums[c * 4] / n;
        cent[c * 3 + 1] = sums[c * 4 + 1] / n;
        cent[c * 3 + 2] = sums[c * 4 + 2] / n;
      }
    }
    if (iter > 2 && changed === 0) break;
  }

  const clusters: Cluster[] = [];
  for (let c = 0; c < k; c++) {
    const n = sums[c * 4 + 3];
    if (n > 0) clusters.push({ L: cent[c * 3], a: cent[c * 3 + 1], b: cent[c * 3 + 2], n });
  }
  return clusters;
}

function clusterDist(c1: Cluster, c2: Cluster): number {
  const dL = c1.L - c2.L;
  const dA = c1.a - c2.a;
  const dB = c1.b - c2.b;
  return Math.sqrt(dL * dL + dA * dA + dB * dB);
}

function mergeClusters(clusters: Cluster[], threshold: number): Cluster[] {
  const list = clusters.map((c) => ({ ...c }));
  for (;;) {
    let bi = -1;
    let bj = -1;
    let bd = threshold;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const d = clusterDist(list[i], list[j]);
        if (d < bd) {
          bd = d;
          bi = i;
          bj = j;
        }
      }
    }
    if (bi < 0) break;
    const a = list[bi];
    const b = list[bj];
    const n = a.n + b.n;
    list[bi] = {
      L: (a.L * a.n + b.L * b.n) / n,
      a: (a.a * a.n + b.a * b.n) / n,
      b: (a.b * a.n + b.b * b.n) / n,
      n,
    };
    list.splice(bj, 1);
  }
  return list;
}

/** Sub-samples up to `max` pixel indices from `idx` into a packed OKLab Float32Array. */
function gatherSamples(lab: Float32Array, idx: Int32Array, count: number, max: number): Float32Array {
  const step = Math.max(1, count / max);
  const n = Math.min(count, max);
  const out = new Float32Array(n * 3);
  let o = 0;
  for (let s = 0; o < n && Math.floor(s) < count; s += step) {
    const p = idx[Math.floor(s)];
    out[o * 3] = lab[p * 3];
    out[o * 3 + 1] = lab[p * 3 + 1];
    out[o * 3 + 2] = lab[p * 3 + 2];
    o++;
  }
  return o === n ? out : out.subarray(0, o * 3);
}

/** Smallest OKLab distance from `c` to any segment joining two palette colors (interior only). */
function blendResidual(c: Cluster, list: Cluster[]): number {
  let best = Infinity;
  for (let a = 0; a < list.length; a++) {
    for (let b = a + 1; b < list.length; b++) {
      const A = list[a];
      const B = list[b];
      const vL = A.L - B.L;
      const vA = A.a - B.a;
      const vB = A.b - B.b;
      const len2 = vL * vL + vA * vA + vB * vB;
      if (len2 < 1e-6) continue;
      const t = ((c.L - B.L) * vL + (c.a - B.a) * vA + (c.b - B.b) * vB) / len2;
      if (t < 0.06 || t > 0.94) continue;
      const r = Math.hypot(c.L - (B.L + t * vL), c.a - (B.a + t * vA), c.b - (B.b + t * vB));
      if (r < best) best = r;
    }
  }
  return best;
}

/**
 * Fraction of the given pixels that have BOTH colors `a` and `b` within their 5x5
 * neighborhood. A color is only an anti-aliasing blend where it actually sits between
 * its two parents — in a multi-logo image orange is "between" red and yellow in color
 * space, yet a field of orange dots is a real color.
 */
function spatialBlendFraction(
  pixels: ArrayLike<number>,
  count: number,
  labels: Int16Array,
  w: number,
  h: number,
  a: number,
  b: number
): number {
  if (count === 0) return 0;
  const step = Math.max(1, Math.floor(count / 3000));
  let hits = 0;
  let n = 0;
  for (let i = 0; i < count; i += step) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    let hasA = false;
    let hasB = false;
    for (let dy = -2; dy <= 2 && !(hasA && hasB); dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= h) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= w) continue;
        const l = labels[yy * w + xx];
        if (l === a) hasA = true;
        else if (l === b) hasB = true;
      }
    }
    if (hasA && hasB) hits++;
    n++;
  }
  return hits / n;
}

/** Palette pairs (a, b) whose OKLab segment passes within `tol` of color `c` (interior). */
function blendParentPairs(c: Cluster, list: Cluster[], tol: number, skip = -1): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let a = 0; a < list.length; a++) {
    if (a === skip) continue;
    for (let b = a + 1; b < list.length; b++) {
      if (b === skip) continue;
      const A = list[a];
      const B = list[b];
      const vL = A.L - B.L;
      const vA = A.a - B.a;
      const vB = A.b - B.b;
      const len2 = vL * vL + vA * vA + vB * vB;
      if (len2 < 1e-6) continue;
      const t = ((c.L - B.L) * vL + (c.a - B.a) * vA + (c.b - B.b) * vB) / len2;
      if (t < 0.06 || t > 0.94) continue;
      const rL = c.L - (B.L + t * vL);
      const rA = c.a - (B.a + t * vA);
      const rB = c.b - (B.b + t * vB);
      if (rL * rL + rA * rA + rB * rB < tol * tol) out.push([a, b]);
    }
  }
  return out;
}

const SPATIAL_BLEND_MIN = 0.4;

/**
 * Removes palette entries that are just anti-aliasing blends of two other entries:
 * colors lying on the OKLab segment between two palette colors whose pixels almost
 * never form a solid interior (they only exist as thin transition bands).
 * Genuine intermediate colors (e.g. a gray icon between black and white) have interiors.
 */
function pruneBlendClusters(
  clusters: Cluster[],
  ci: ColorIndex,
  opaque: Uint8Array,
  w: number,
  h: number
): Cluster[] {
  const K = clusters.length;
  if (K < 3) return clusters;
  const N = w * h;
  const hard = new Int16Array(N).fill(-1);
  const near = nearestPerSlot(ci, clusters);
  for (let p = 0; p < N; p++) {
    if (opaque[p]) hard[p] = near.best[ci.slot[p]];
  }
  const total = new Float64Array(K);
  const interior = new Float64Array(K);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const l = hard[p];
      if (l < 0) continue;
      total[l]++;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) continue;
      let deep = true;
      for (let dy = -1; dy <= 1 && deep; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (hard[p + dy * w + dx] !== l) {
            deep = false;
            break;
          }
        }
      }
      if (deep) interior[l]++;
    }
  }

  const fracs = new Float64Array(K);
  for (let c = 0; c < K; c++) fracs[c] = total[c] > 0 ? interior[c] / total[c] : 0;

  const removed = new Uint8Array(K);
  const members = new Int32Array(N);
  for (let c = 0; c < K; c++) {
    if (fracs[c] >= BLEND_INTERIOR_MAX) continue;
    const pairs = blendParentPairs(clusters[c], clusters, 0.045, c).filter(
      ([pa, pb]) => fracs[pa] >= BLEND_INTERIOR_MAX && fracs[pb] >= BLEND_INTERIOR_MAX
    );
    if (pairs.length === 0) continue;
    let m = 0;
    for (let p = 0; p < N; p++) if (hard[p] === c) members[m++] = p;
    for (const [pa, pb] of pairs) {
      if (spatialBlendFraction(members, m, hard, w, h, pa, pb) >= SPATIAL_BLEND_MIN) {
        removed[c] = 1;
        break;
      }
    }
  }
  return clusters.filter((_, i) => !removed[i]);
}

// ---------- Unique-color index ----------

/** Logos repeat the same few RGB values; nearest-color queries run once per unique color. */
interface ColorIndex {
  slot: Int32Array; // pixel -> unique color slot (-1 = transparent)
  ulab: Float32Array; // packed OKLab per slot
  count: number;
}

/** Nearest palette entry per unique color, optionally extending a previous result. */
function nearestPerSlot(
  ci: ColorIndex,
  pal: Cluster[],
  prev?: { best: Int16Array; dist: Float32Array; paletteSize: number }
): { best: Int16Array; dist: Float32Array; paletteSize: number } {
  const K = pal.length;
  const reuse = prev !== undefined && prev.paletteSize <= K;
  const best = reuse ? prev.best : new Int16Array(ci.count);
  const dist = reuse ? prev.dist : new Float32Array(ci.count);
  const first = reuse ? prev.paletteSize : 0;
  for (let u = 0; u < ci.count; u++) {
    const L = ci.ulab[u * 3];
    const A = ci.ulab[u * 3 + 1];
    const B = ci.ulab[u * 3 + 2];
    let b = reuse ? best[u] : 0;
    let bd = reuse ? dist[u] * dist[u] : Infinity;
    for (let c = first; c < K; c++) {
      const dL = L - pal[c].L;
      const dA = A - pal[c].a;
      const dB = B - pal[c].b;
      const d = dL * dL + dA * dA + dB * dB;
      if (d < bd) {
        bd = d;
        b = c;
      }
    }
    best[u] = b;
    dist[u] = Math.sqrt(bd);
  }
  return { best, dist, paletteSize: K };
}

/** Square dilation of a binary mask (separable max filter). */
function dilateMask(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let last = -Infinity;
    for (let x = 0; x < w; x++) if (mask[row + x]) last = x; else if (x - last <= r) tmp[row + x] = 1;
    for (let x = 0; x < w; x++) if (mask[row + x]) tmp[row + x] = 1;
    last = Infinity;
    for (let x = w - 1; x >= 0; x--) if (mask[row + x]) last = x; else if (last - x <= r) tmp[row + x] = 1;
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < w; x++) {
    let last = -Infinity;
    for (let y = 0; y < h; y++) if (tmp[y * w + x]) { last = y; out[y * w + x] = 1; } else if (y - last <= r) out[y * w + x] = 1;
    last = Infinity;
    for (let y = h - 1; y >= 0; y--) if (tmp[y * w + x]) last = y; else if (last - y <= r) out[y * w + x] = 1;
  }
  return out;
}

// ---------- Mixture assignment ----------

const PAIR_PENALTY = 0.01;
/**
 * How close to the A–B segment a color must be to count as their local AA blend. HD inputs
 * (many similar brand colors) need the looser bound; small inputs keep the tighter one.
 */
const BETWEEN_RESIDUAL_LOWRES = 0.05;
const BETWEEN_RESIDUAL_HD = 0.08;

interface Assignment {
  labA: Int16Array;
  labB: Int16Array; // -1 when pure
  wA: Float32Array;
  cost: Float32Array;
  /** Nearest pure palette color per unique RGB, reusable when the palette grows. */
  near: { best: Int16Array; dist: Float32Array; paletteSize: number };
  /** Per-pixel nearest color (to detect which pixels a palette change affects). */
  hard: Int16Array;
}

function assignMixtures(
  lab: Float32Array,
  alpha: Uint8Array,
  w: number,
  h: number,
  pal: Cluster[],
  transparentIdx: number,
  flat: Uint8Array,
  ci: ColorIndex,
  betweenResidual: number,
  prev?: Assignment,
  preferLocal = false
): Assignment {
  const localPure = new Int16Array(8);
  const N = w * h;
  const K = pal.length;
  const labA = new Int16Array(N);
  const labB = new Int16Array(N).fill(-1);
  const wA = new Float32Array(N).fill(1);
  const cost = new Float32Array(N);
  // Nearest pure color per unique RGB (extends the previous pass when the palette grew)
  const near = nearestPerSlot(ci, pal, prev?.near);
  const hard = new Int16Array(N);
  const hardD = new Float32Array(N);
  const pL = new Float32Array(K);
  const pA = new Float32Array(K);
  const pB = new Float32Array(K);
  for (let c = 0; c < K; c++) {
    pL[c] = pal[c].L;
    pA[c] = pal[c].a;
    pB[c] = pal[c].b;
  }
  for (let p = 0; p < N; p++) {
    if (alpha[p] < 8) {
      hard[p] = transparentIdx;
      hardD[p] = 0;
      continue;
    }
    const u = ci.slot[p];
    hard[p] = near.best[u];
    hardD[p] = near.dist[u];
  }

  // Incremental pass: only pixels within reach (≤ 4 px) of a changed nearest color, or
  // still poorly explained (they may now use a new color), need to be re-solved.
  let dirty: Uint8Array | null = null;
  if (prev) {
    const changed = new Uint8Array(N);
    for (let p = 0; p < N; p++) if (hard[p] !== prev.hard[p]) changed[p] = 1;
    dirty = dilateMask(changed, w, h, 4);
  }

  // between[c][a][b] = c lies inside the OKLab segment a–b (a blend of the two)
  const between = new Uint8Array(K * K * K);
  for (let c = 0; c < K; c++) {
    for (let a = 0; a < K; a++) {
      for (let b = 0; b < K; b++) {
        if (a === b || a === c || b === c) continue;
        const vL = pL[a] - pL[b];
        const vA = pA[a] - pA[b];
        const vB = pB[a] - pB[b];
        const len2 = vL * vL + vA * vA + vB * vB;
        if (len2 < 1e-6) continue;
        const t = ((pL[c] - pL[b]) * vL + (pA[c] - pA[b]) * vA + (pB[c] - pB[b]) * vB) / len2;
        if (t < 0.1 || t > 0.9) continue;
        const res = Math.hypot(pL[c] - (pL[b] + t * vL), pA[c] - (pA[b] + t * vA), pB[c] - (pB[b] + t * vB));
        if (res < betweenResidual) between[c * K * K + a * K + b] = 1;
      }
    }
  }

  // deep[p]: confidently pure pixel whose whole 3x3 shares its label (a solid interior)
  const deep = new Uint8Array(N);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (alpha[p] < 8 || hardD[p] > 0.06) continue;
      const l = hard[p];
      let ok = true;
      for (let dy = -1; dy <= 1 && ok; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const q = p + dy * w + dx;
          if (hard[q] !== l || hardD[q] > 0.06) {
            ok = false;
            break;
          }
        }
      }
      deep[p] = ok ? 1 : 0;
    }
  }
  const deepSupport = new Int16Array(32);
  const dropCand = new Uint8Array(32);

  const cand = new Int16Array(32);
  const candCount = new Int16Array(32);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (alpha[p] < 8) {
        labA[p] = transparentIdx;
        continue;
      }
      if (dirty && prev && !dirty[p] && prev.cost[p] <= 0.06) {
        labA[p] = prev.labA[p];
        labB[p] = prev.labB[p];
        wA[p] = prev.wA[p];
        cost[p] = prev.cost[p];
        continue;
      }
      // Flat interiors are never edge blends: nearest pure color, no neighborhood search
      if (flat[p] && alpha[p] >= 250) {
        labA[p] = hard[p];
        cost[p] = hardD[p];
        continue;
      }
      // Candidate colors: confidently-pure hard labels in a 5x5 window (+ own nearest)
      let nc = 0;
      cand[nc] = hard[p];
      candCount[nc++] = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (alpha[q] < 8 || hardD[q] > 0.06) continue;
          const lq = hard[q];
          let found = -1;
          for (let i = 0; i < nc; i++) {
            if (cand[i] === lq) {
              found = i;
              break;
            }
          }
          if (found >= 0) candCount[found]++;
          else if (nc < 32) {
            cand[nc] = lq;
            candCount[nc++] = 1;
          }
        }
      }

      // Drop candidates that are just the AA blend of two other local colors: a color
      // lying between two well-supported local colors, with no solid interior of its own
      // here (e.g. a gray halo between black and white, even if gray is real elsewhere).
      if (K >= 3 && nc >= 3) {
        deepSupport.fill(0, 0, nc);
        for (let dy = -3; dy <= 3; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -3; dx <= 3; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = yy * w + xx;
            if (!deep[q]) continue;
            for (let i = 0; i < nc; i++) {
              if (cand[i] === hard[q]) {
                deepSupport[i]++;
                break;
              }
            }
          }
        }
        for (let i = 0; i < nc; i++) {
          dropCand[i] = 0;
          if (deepSupport[i] !== 0) continue;
          const c = cand[i];
          search: for (let ia = 0; ia < nc; ia++) {
            if (ia === i || (deepSupport[ia] === 0 && candCount[ia] < 3)) continue;
            for (let ib = ia + 1; ib < nc; ib++) {
              if (ib === i || (deepSupport[ib] === 0 && candCount[ib] < 3)) continue;
              if (between[c * K * K + cand[ia] * K + cand[ib]]) {
                dropCand[i] = 1;
                break search;
              }
            }
          }
        }
        let write = 0;
        for (let i = 0; i < nc; i++) {
          if (dropCand[i]) continue;
          cand[write] = cand[i];
          candCount[write] = candCount[i];
          write++;
        }
        nc = write;
      }

      const L = lab[p * 3];
      const A = lab[p * 3 + 1];
      const B = lab[p * 3 + 2];

      // Pure candidates
      let bestCost = Infinity;
      let bA = cand[0];
      let bB = -1;
      let bW = 1;
      for (let i = 0; i < nc; i++) {
        const c = cand[i];
        const eL = L - pL[c];
        const eA = A - pA[c];
        const eB = B - pB[c];
        const d = Math.sqrt(eL * eL + eA * eA + eB * eB);
        if (d < bestCost) {
          bestCost = d;
          bA = c;
        }
      }
      // Pair blends among local candidates; thin strokes may have no pure core nearby,
      // so poorly explained pixels retry against every palette pair. Pixels inside a flat
      // region are never edge blends: they stay pure (a missing color then surfaces as
      // "unexplained" and is added to the palette instead of being faked as a blend).
      for (let pass = flat[p] ? 2 : 0; pass < 2; pass++) {
        if (pass === 1) {
          if (bestCost <= 0.06 || nc >= K) break;
          nc = Math.min(32, K);
          for (let i = 0; i < nc; i++) cand[i] = i;
        }
        for (let i = 0; i < nc; i++) {
          const ca = cand[i];
          for (let j = i + 1; j < nc; j++) {
            const cb = cand[j];
            const vL = pL[ca] - pL[cb];
            const vA = pA[ca] - pA[cb];
            const vB = pB[ca] - pB[cb];
            const len2 = vL * vL + vA * vA + vB * vB;
            if (len2 < 1e-6) continue;
            const t = ((L - pL[cb]) * vL + (A - pA[cb]) * vA + (B - pB[cb]) * vB) / len2;
            if (t <= 0.02 || t >= 0.98) continue;
            const rL = L - (pL[cb] + t * vL);
            const rA = A - (pA[cb] + t * vA);
            const rB = B - (pB[cb] + t * vB);
            const d = Math.sqrt(rL * rL + rA * rA + rB * rB) + PAIR_PENALTY * (pass * 2 + 1);
            if (d < bestCost) {
              bestCost = d;
              bA = ca;
              bB = cb;
              bW = t;
            }
          }
        }
      }

      // Local explanation first (HD): if pure pixels of colors a and b touch this pixel and
      // their blend explains it, prefer that over a palette color that no neighbor has —
      // e.g. a dot's anti-aliased rim is orange+white, not a pink from another logo.
      if (preferLocal && x > 0 && y > 0 && x < w - 1 && y < h - 1) {
        let nl = 0;
        let supA = false;
        let supB = bB < 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const q = p + dy * w + dx;
            if (alpha[q] < 8 || hardD[q] > 0.06) continue;
            const l = hard[q];
            if (l === bA) supA = true;
            if (l === bB) supB = true;
            let seen = false;
            for (let i = 0; i < nl; i++) if (localPure[i] === l) seen = true;
            if (!seen && nl < 8) localPure[nl++] = l;
          }
        }
        if (!(supA && supB) && nl >= 2) {
          let lc = Infinity;
          let la = -1;
          let lb = -1;
          let lw = 1;
          for (let i = 0; i < nl; i++) {
            for (let j = i + 1; j < nl; j++) {
              const ca = localPure[i];
              const cb = localPure[j];
              const vL = pL[ca] - pL[cb];
              const vA = pA[ca] - pA[cb];
              const vB = pB[ca] - pB[cb];
              const len2 = vL * vL + vA * vA + vB * vB;
              if (len2 < 1e-6) continue;
              const t = Math.max(0, Math.min(1, ((L - pL[cb]) * vL + (A - pA[cb]) * vA + (B - pB[cb]) * vB) / len2));
              const rL = L - (pL[cb] + t * vL);
              const rA = A - (pA[cb] + t * vA);
              const rB = B - (pB[cb] + t * vB);
              const d = Math.sqrt(rL * rL + rA * rA + rB * rB);
              if (d < lc) {
                lc = d;
                la = ca;
                lb = cb;
                lw = t;
              }
            }
          }
          if (la >= 0 && lc < 0.06) {
            bestCost = lc;
            bA = la;
            bB = lw >= 0.999 || lw <= 0.001 ? -1 : lb;
            bW = lw;
            if (bB < 0 && lw <= 0.001) bA = lb;
          }
        }
      }

      if (alpha[p] < 250) {
        // Semi-transparent edge: blend between the color and transparency
        labA[p] = bA;
        labB[p] = transparentIdx;
        wA[p] = alpha[p] / 255;
        cost[p] = bestCost;
        continue;
      }

      if (bB >= 0 && bW < 0.5) {
        labA[p] = bB;
        labB[p] = bA;
        wA[p] = 1 - bW;
      } else {
        labA[p] = bA;
        labB[p] = bB;
        wA[p] = bB >= 0 ? bW : 1;
      }
      cost[p] = bestCost;
    }
  }

  return { labA, labB, wA, cost, near, hard };
}

function coverageOf(asg: Assignment, p: number, color: number): number {
  if (asg.labA[p] === color) return asg.wA[p];
  if (asg.labB[p] === color) return 1 - asg.wA[p];
  return 0;
}

/**
 * Thin-stroke preservation. A 1-px stroke (or a sub-pixel hairline) has a coverage
 * ridge that the low-pass reconstruction kernel attenuates below the 0.5 iso level,
 * which breaks thin letters into dashes. Ridge pixels that continue along a line are
 * lifted so the stroke survives as a continuous thin shape; isolated single-pixel
 * bumps (JPEG noise) are not lines and are left to fade.
 */
/**
 * Spatial coherence (Iterated Conditional Modes) for pure pixels: each one takes the
 * palette color minimizing  colorError + λ·(differing 8-neighbors), choosing among its
 * own and its neighbors' colors. Gradients and textured fills stop dithering between two
 * similar colors and become clean contiguous bands; true edges (large contrast) keep.
 */
const ICM_LAMBDA = 0.02;
const ICM_ITERS = 3;

function regularizePureLabels(
  asg: Assignment,
  lab: Float32Array,
  alpha: Uint8Array,
  w: number,
  h: number,
  pal: Cluster[],
  transparentIdx: number
): void {
  const K = pal.length;
  const labels = asg.labA;
  const cand = new Int16Array(10);
  const nb = new Int16Array(8);

  // Blended pixels are only real edges when pure pixels of BOTH their colors are nearby;
  // otherwise (textured gradients, dithering) they are fills and get regularized as pure.
  const N = w * h;
  const pureOf = (q: number, c: number) => asg.labB[q] < 0 && labels[q] === c;
  const released: number[] = [];
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const p = y * w + x;
      const b = asg.labB[p];
      if (b < 0 || b === transparentIdx || alpha[p] < 250) continue;
      const a = labels[p];
      let hasA = false;
      let hasB = false;
      for (let dy = -2; dy <= 2 && !(hasA && hasB); dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const q = p + dy * w + dx;
          if (pureOf(q, a)) hasA = true;
          else if (pureOf(q, b)) hasB = true;
        }
      }
      if (!(hasA && hasB)) released.push(p);
    }
  }
  for (const p of released) {
    asg.labB[p] = -1;
    asg.wA[p] = 1;
  }
  void N;

  for (let iter = 0; iter < ICM_ITERS; iter++) {
    let changes = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        if (asg.labB[p] >= 0 || alpha[p] < 250) continue;
        const cur = labels[p];
        if (cur < 0 || cur >= K || cur === transparentIdx) continue;
        let n = 0;
        let nc = 0;
        cand[nc++] = cur;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const q = p + dy * w + dx;
            // blended neighbors vote with their majority color
            const l = labels[q];
            nb[n++] = l;
            if (l < 0 || l >= K || l === transparentIdx) continue;
            let seen = false;
            for (let i = 0; i < nc; i++) if (cand[i] === l) seen = true;
            if (!seen) cand[nc++] = l;
          }
        }
        if (nc === 1) continue;
        const L = lab[p * 3];
        const A = lab[p * 3 + 1];
        const B = lab[p * 3 + 2];
        let best = cur;
        let bestCost = Infinity;
        for (let i = 0; i < nc; i++) {
          const c = cand[i];
          const C = pal[c];
          const dL = L - C.L;
          const dA = A - C.a;
          const dB = B - C.b;
          let cost = Math.sqrt(dL * dL + dA * dA + dB * dB);
          for (let k = 0; k < 8; k++) if (nb[k] !== c) cost += ICM_LAMBDA;
          if (cost < bestCost) {
            bestCost = cost;
            best = c;
          }
        }
        if (best !== cur) {
          labels[p] = best;
          changes++;
        }
      }
    }
    if (changes === 0) break;
  }
}

/**
 * Best ink for a set of pixels seen as blends ink·t + bg·(1−t): least total residual,
 * penalizing inks the object never gets close to (collinear gray vs black on white).
 */
function fitObjectInk(members: number[], lab: Float32Array, pal: Cluster[], bg: number): number {
  const G = pal[bg];
  let ink = -1;
  let bestErr = Infinity;
  for (let c = 0; c < pal.length; c++) {
    if (c === bg) continue;
    const C = pal[c];
    const vL = C.L - G.L;
    const vA = C.a - G.a;
    const vB = C.b - G.b;
    const len2 = vL * vL + vA * vA + vB * vB;
    if (len2 < 1e-4) continue;
    let e = 0;
    let maxT = 0;
    for (const p of members) {
      const L = lab[p * 3] - G.L;
      const A = lab[p * 3 + 1] - G.a;
      const B = lab[p * 3 + 2] - G.b;
      const t = Math.max(0, Math.min(1, (L * vL + A * vA + B * vB) / len2));
      if (t > maxT) maxT = t;
      const rL = L - t * vL;
      const rA = A - t * vA;
      const rB = B - t * vB;
      e += Math.sqrt(rL * rL + rA * rA + rB * rB);
      if (e >= bestErr) break;
    }
    e += Math.max(0, 0.9 - maxT) * 0.08 * members.length;
    if (e < bestErr) {
      bestErr = e;
      ink = c;
    }
  }
  if (ink < 0 || bestErr / Math.max(1, members.length) > 0.06) return -1;
  // Single-ink means EVERY pixel sits on the ink–background line: a multi-color logo
  // (red body, cream script) can have a small mean error yet many off-line pixels.
  const C = pal[ink];
  const vL = C.L - G.L;
  const vA = C.a - G.a;
  const vB = C.b - G.b;
  const len2 = vL * vL + vA * vA + vB * vB;
  let off = 0;
  for (const p of members) {
    const L = lab[p * 3] - G.L;
    const A = lab[p * 3 + 1] - G.a;
    const B = lab[p * 3 + 2] - G.b;
    const t = Math.max(0, Math.min(1, (L * vL + A * vA + B * vB) / len2));
    const rL = L - t * vL;
    const rA = A - t * vA;
    const rB = B - t * vB;
    if (rL * rL + rA * rA + rB * rB > 0.07 * 0.07) off++;
  }
  return off <= members.length * 0.03 ? ink : -1;
}

/**
 * Small single-ink objects (dots, small letters, ® marks) sitting on one background color:
 * their pixels are mostly anti-aliased blends, so per-pixel solving can pick a wrong but
 * nearby palette color (light orange dots read as yellow). Each enclosed object gets the
 * single ink that explains all its pixels as blends with the background.
 */
function resolveSmallObjects(
  asg: Assignment,
  lab: Float32Array,
  alpha: Uint8Array,
  w: number,
  h: number,
  pal: Cluster[],
  transparentIdx: number,
  maxObject: number
): void {
  const N = w * h;
  const K = pal.length;
  const pureCount = new Int32Array(K);
  for (let p = 0; p < N; p++) {
    const l = asg.labA[p];
    if (asg.labB[p] < 0 && l >= 0 && l < K) pureCount[l]++;
  }
  const comp = new Int32Array(N);
  const stack = new Int32Array(N);
  let stamp = 0;
  // Only real backgrounds: colors covering ≥ 2% of the image, at most the 4 largest
  const bgs = Array.from({ length: K }, (_, c) => c)
    .filter((c) => c !== transparentIdx && pureCount[c] >= Math.max(5000, N * 0.02))
    .sort((a, b) => pureCount[b] - pureCount[a])
    .slice(0, 4);
  for (const bg of bgs) {
    const isBg = (q: number) => asg.labB[q] < 0 && asg.labA[q] === bg;
    const passBase = stamp;
    for (let s0 = 0; s0 < N; s0++) {
      if (isBg(s0) || alpha[s0] < 250 || comp[s0] > passBase) continue;
      stamp++;
      const id = stamp;
      const members: number[] = [];
      let sp = 0;
      stack[sp++] = s0;
      comp[s0] = id;
      let ok = true;
      while (sp > 0) {
        const p = stack[--sp];
        if (ok) members.push(p);
        if (members.length > maxObject) ok = false;
        const x = p % w;
        const y = (p - x) / w;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) {
            ok = false;
            continue;
          }
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) {
              ok = false;
              continue;
            }
            const q = yy * w + xx;
            if (isBg(q) || comp[q] === id) continue;
            if (alpha[q] < 250) ok = false;
            if (comp[q] <= passBase) {
              comp[q] = id;
              stack[sp++] = q;
            }
          }
        }
      }
      if (!ok || members.length < 3) continue;
      const ink = fitObjectInk(members, lab, pal, bg);
      if (ink < 0) continue;
      const G = pal[bg];
      const C = pal[ink];
      const vL = C.L - G.L;
      const vA = C.a - G.a;
      const vB = C.b - G.b;
      const len2 = vL * vL + vA * vA + vB * vB;
      const coverage = (p: number) => Math.max(
        0,
        Math.min(
          1,
          ((lab[p * 3] - G.L) * vL + (lab[p * 3 + 1] - G.a) * vA + (lab[p * 3 + 2] - G.b) * vB) / len2
        )
      );
      // A single ink over the background only explains mid tones along 1 px antialiased edges.
      // Mid tones that form plateaus (neighbouring pixels sharing the same shade) are real
      // shading, such as chrome rings, and must keep their own greys.
      let plateau = 0;
      for (const p of members) {
        const t = coverage(p);
        if (t < 0.2 || t > 0.8) continue;
        let same = 0;
        for (const q of [p - 1, p + 1, p - w, p + w]) {
          if (q < 0 || q >= N || comp[q] !== id) continue;
          const u = coverage(q);
          if (u >= 0.2 && u <= 0.8 && Math.abs(u - t) < 0.12) same++;
        }
        if (same >= 2) plateau++;
      }
      if (plateau > members.length * 0.12) continue;
      for (const p of members) {
        const t = coverage(p);
        if (t >= 0.5) {
          asg.labA[p] = ink;
          asg.labB[p] = t >= 0.98 ? -1 : bg;
          asg.wA[p] = t >= 0.98 ? 1 : t;
        } else {
          asg.labA[p] = bg;
          asg.labB[p] = t <= 0.02 ? -1 : ink;
          asg.wA[p] = t <= 0.02 ? 1 : 1 - t;
        }
      }
    }
  }
}

/**
 * Region merging: connected same-color regions smaller than `maxArea` px are absorbed by
 * the adjacent region with the closest color (if within `maxDist`), smallest first. This
 * removes fragments (half-yellow orange dots, gray chips in cream lettering) while
 * keeping each pixel's anti-aliasing blend with the background.
 */
function mergeSmallRegions(
  asg: Assignment,
  w: number,
  h: number,
  pal: Cluster[],
  transparentIdx: number,
  maxArea: number,
  maxDist: number
): void {
  const N = w * h;
  const K = pal.length;
  const labels = asg.labA;
  const region = new Int32Array(N).fill(-1);
  const stack = new Int32Array(N);
  const starts: number[] = [];
  const sizes: number[] = [];
  // Label connected components (4-connectivity) of labA
  for (let s0 = 0; s0 < N; s0++) {
    if (region[s0] >= 0) continue;
    const l = labels[s0];
    const id = starts.length;
    let sp = 0;
    let size = 0;
    stack[sp++] = s0;
    region[s0] = id;
    while (sp > 0) {
      const p = stack[--sp];
      size++;
      const x = p % w;
      if (x > 0 && region[p - 1] < 0 && labels[p - 1] === l) { region[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && region[p + 1] < 0 && labels[p + 1] === l) { region[p + 1] = id; stack[sp++] = p + 1; }
      if (p >= w && region[p - w] < 0 && labels[p - w] === l) { region[p - w] = id; stack[sp++] = p - w; }
      if (p + w < N && region[p + w] < 0 && labels[p + w] === l) { region[p + w] = id; stack[sp++] = p + w; }
    }
    starts.push(s0);
    sizes.push(size);
  }
  const order = starts.map((_, i) => i).filter((i) => sizes[i] <= maxArea);
  order.sort((a, b) => sizes[a] - sizes[b]);
  const shared = new Float64Array(K + 1);
  for (const id of order) {
    const s0 = starts[id];
    const l = labels[s0];
    if (l < 0 || l >= K || l === transparentIdx) continue;
    // gather the region's pixels (labels may have changed through earlier merges)
    let sp = 0;
    const members: number[] = [];
    const seen = new Set<number>();
    stack[sp++] = s0;
    seen.add(s0);
    shared.fill(0);
    while (sp > 0) {
      const p = stack[--sp];
      members.push(p);
      const x = p % w;
      const nbs = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
      for (const q of nbs) {
        if (q < 0 || q >= N) continue;
        const ql = labels[q];
        if (ql === l) {
          if (region[q] === id && !seen.has(q)) {
            seen.add(q);
            stack[sp++] = q;
          }
        } else if (ql >= 0 && ql < K && ql !== transparentIdx) {
          shared[ql]++;
        }
      }
    }
    let target = -1;
    let bestD = maxDist;
    for (let c = 0; c < K; c++) {
      if (shared[c] === 0) continue;
      const d = clusterDist(pal[c], pal[l]);
      if (d < bestD) {
        bestD = d;
        target = c;
      }
    }
    if (target < 0) continue;
    for (const p of members) {
      labels[p] = target;
      if (asg.labB[p] === target) {
        asg.labB[p] = -1;
        asg.wA[p] = 1;
      }
    }
  }
}

/**
 * Thin strokes with no solid ink nearby (small text, ® marks, hairlines) have only
 * blended pixels, so per-pixel solving scatters them across several similar palette
 * colors. Each connected stroke instead gets ONE ink color — the palette color that
 * best explains all its pixels as blends with the surrounding color.
 */
function resolveOrphanStrokes(
  asg: Assignment,
  lab: Float32Array,
  ci: ColorIndex,
  alpha: Uint8Array,
  flat: Uint8Array,
  w: number,
  h: number,
  pal: Cluster[]
): void {
  const N = w * h;
  const K = pal.length;
  const CONF = 0.06;
  const confident = (q: number) => alpha[q] >= 250 && asg.near.dist[ci.slot[q]] <= CONF;

  // Orphan: an edge pixel whose 3x3 neighborhood holds at most one confident color
  // (the surrounding one) — i.e. no solid ink to anchor its blend.
  const orphan = new Uint8Array(N);
  const seen = new Int16Array(4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (flat[p] || alpha[p] < 250 || (asg.labB[p] < 0 && confident(p))) continue;
      let ns = 0;
      let many = false;
      for (let dy = -1; dy <= 1 && !many; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (!confident(q)) continue;
          const l = asg.hard[q];
          let i = 0;
          while (i < ns && seen[i] !== l) i++;
          if (i === ns) {
            if (ns === 1) {
              many = true;
              break;
            }
            seen[ns++] = l;
          }
        }
      }
      if (!many && ns === 1) orphan[p] = 1;
    }
  }

  const compLabel = new Int32Array(N).fill(-1);
  const stack = new Int32Array(N);
  const members: number[] = [];
  const surroundVotes = new Float64Array(K + 1);
  const errs = new Float64Array(K);
  for (let start = 0; start < N; start++) {
    if (!orphan[start] || compLabel[start] >= 0) continue;
    members.length = 0;
    let sp = 0;
    stack[sp++] = start;
    compLabel[start] = start;
    while (sp > 0) {
      const p = stack[--sp];
      members.push(p);
      const x = p % w;
      const y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (orphan[q] && compLabel[q] < 0) {
            compLabel[q] = start;
            stack[sp++] = q;
          }
        }
      }
    }
    if (members.length < 3 || members.length > 4000) continue;

    // Surrounding color: majority confident label around the stroke
    surroundVotes.fill(0);
    for (const p of members) {
      const x = p % w;
      const y = (p - x) / w;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (confident(q)) surroundVotes[asg.hard[q]]++;
        }
      }
    }
    let bg = -1;
    for (let c = 0; c < K; c++) if (bg < 0 || surroundVotes[c] > surroundVotes[bg]) bg = c;
    if (bg < 0 || surroundVotes[bg] === 0) continue;
    const G = pal[bg];

    // Ink: the color whose blend line with the surround best explains every pixel
    errs.fill(0);
    for (let c = 0; c < K; c++) {
      if (c === bg) {
        errs[c] = Infinity;
        continue;
      }
      const C = pal[c];
      const vL = C.L - G.L;
      const vA = C.a - G.a;
      const vB = C.b - G.b;
      const len2 = vL * vL + vA * vA + vB * vB;
      if (len2 < 1e-6) {
        errs[c] = Infinity;
        continue;
      }
      let e = 0;
      let maxT = 0;
      for (const p of members) {
        const L = lab[p * 3] - G.L;
        const A = lab[p * 3 + 1] - G.a;
        const B = lab[p * 3 + 2] - G.b;
        const t = Math.max(0, Math.min(1, (L * vL + A * vA + B * vB) / len2));
        if (t > maxT) maxT = t;
        const rL = L - t * vL;
        const rA = A - t * vA;
        const rB = B - t * vB;
        e += Math.sqrt(rL * rL + rA * rA + rB * rB);
      }
      // Collinear inks (gray vs black on white) fit equally: prefer the one the stroke's
      // core actually reaches, not a more extreme color it never gets close to.
      errs[c] = e + Math.max(0, 0.9 - maxT) * 0.08 * members.length;
    }
    let ink = -1;
    for (let c = 0; c < K; c++) if (ink < 0 || errs[c] < errs[ink]) ink = c;
    if (ink < 0 || !isFinite(errs[ink]) || errs[ink] / members.length > 0.06) continue;

    const C = pal[ink];
    const vL = C.L - G.L;
    const vA = C.a - G.a;
    const vB = C.b - G.b;
    const len2 = vL * vL + vA * vA + vB * vB;
    for (const p of members) {
      const L = lab[p * 3] - G.L;
      const A = lab[p * 3 + 1] - G.a;
      const B = lab[p * 3 + 2] - G.b;
      const t = Math.max(0, Math.min(1, (L * vL + A * vA + B * vB) / len2));
      if (t >= 0.5) {
        asg.labA[p] = ink;
        asg.labB[p] = t >= 0.999 ? -1 : bg;
        asg.wA[p] = t >= 0.999 ? 1 : t;
      } else {
        asg.labA[p] = bg;
        asg.labB[p] = t <= 0.001 ? -1 : ink;
        asg.wA[p] = t <= 0.001 ? 1 : 1 - t;
      }
    }
  }
}

const RIDGE_PEAK = 0.58;

function boostThinRidges(
  asg: Assignment,
  w: number,
  h: number,
  transparentIdx: number,
  kernel: [number, number]
): void {
  // Peak of a 1-px line after reconstruction: w0·c + w1·(c1 + c2)
  const w0 = cubicKernel(0, kernel[0], kernel[1]);
  const w1 = cubicKernel(1, kernel[0], kernel[1]);
  const N = w * h;
  const newA = new Float32Array(asg.wA);
  // Across-directions and their perpendicular (along-line) partners
  const dirs: Array<[number, number, number, number]> = [
    [1, 0, 0, 1],
    [0, 1, 1, 0],
    [1, 1, 1, -1],
    [1, -1, 1, 1],
  ];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (asg.labB[p] < 0) continue; // pure pixels already reconstruct fine
      for (let side = 0; side < 2; side++) {
        const m = side === 0 ? asg.labA[p] : asg.labB[p];
        if (m === transparentIdx) continue;
        const cov = side === 0 ? asg.wA[p] : 1 - asg.wA[p];
        if (cov < 0.18 || cov >= 0.97) continue;
        const partner = side === 0 ? asg.labB[p] : asg.labA[p];

        let target = -1;
        for (const [ax, ay, lx, ly] of dirs) {
          const c1 = coverageOf(asg, p + ay * w + ax, m);
          const c2 = coverageOf(asg, p - ay * w - ax, m);
          if (!(c1 < cov - 0.12 && c2 < cov - 0.12 && c1 < 0.6 && c2 < 0.6)) continue;
          // A real thin stroke sits on one surrounding color on both sides (not a color junction)
          const q1 = p + ay * w + ax;
          const q2 = p - ay * w - ax;
          if (c1 + coverageOf(asg, q1, partner) < 0.9 || c2 + coverageOf(asg, q2, partner) < 0.9) {
            continue;
          }
          const l1 = coverageOf(asg, p + ly * w + lx, m);
          const l2 = coverageOf(asg, p - ly * w - lx, m);
          if (Math.max(l1, l2) < cov * 0.6) continue; // isolated bump, not a line
          // Minimal lift so the reconstructed peak lands just above the 0.5 iso level
          const t = Math.min(1, (RIDGE_PEAK - w1 * (c1 + c2)) / w0);
          if (t > target) target = t;
        }
        if (target <= cov) continue;
        newA[p] = side === 0 ? target : 1 - target;
        break;
      }
    }
  }
  for (let p = 0; p < N; p++) {
    if (asg.labB[p] < 0) continue;
    if (newA[p] < 0.5) {
      const a = asg.labA[p];
      asg.labA[p] = asg.labB[p];
      asg.labB[p] = a;
      asg.wA[p] = 1 - newA[p];
    } else {
      asg.wA[p] = newA[p];
    }
  }
}

/**
 * Stencil collapse for monochrome mode: the background color (border majority) stays,
 * every other color becomes one ink layer (coverage-weighted mean color).
 */
function collapseToMonochrome(
  asg: Assignment,
  clusters: Cluster[],
  w: number,
  h: number,
  transparentIdx: number
): { clusters: Cluster[]; transparentIdx: number } | null {
  const K = clusters.length;
  const N = w * h;
  const borderVotes = new Float64Array(K + 1);
  const vote = (p: number) => {
    const l = asg.labA[p];
    borderVotes[l === transparentIdx ? K : l] += 1;
  };
  for (let x = 0; x < w; x++) {
    vote(x);
    vote((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    vote(y * w);
    vote(y * w + w - 1);
  }
  let bg = 0;
  for (let c = 1; c <= K; c++) if (borderVotes[c] > borderVotes[bg]) bg = c;
  const bgIsTransparent = bg === K;

  const weight = new Float64Array(K);
  for (let p = 0; p < N; p++) {
    const la = asg.labA[p];
    if (la < K) weight[la] += asg.wA[p];
    const lb = asg.labB[p];
    if (lb >= 0 && lb < K) weight[lb] += 1 - asg.wA[p];
  }
  let sw = 0;
  let sL = 0;
  let sa = 0;
  let sb = 0;
  for (let c = 0; c < K; c++) {
    if (c === bg) continue;
    sw += weight[c];
    sL += clusters[c].L * weight[c];
    sa += clusters[c].a * weight[c];
    sb += clusters[c].b * weight[c];
  }
  if (sw <= 0) return null;
  const ink: Cluster = { L: sL / sw, a: sa / sw, b: sb / sw, n: sw };

  const out = bgIsTransparent ? [ink] : [clusters[bg], ink];
  const inkIdx = out.length - 1;
  const newT = out.length;
  const map = (l: number) => (l < 0 ? -1 : l === transparentIdx ? newT : l === bg ? 0 : inkIdx);
  for (let p = 0; p < N; p++) {
    const a = map(asg.labA[p]);
    const b = map(asg.labB[p]);
    if (b < 0 || a === b) {
      asg.labA[p] = a;
      asg.labB[p] = -1;
      asg.wA[p] = 1;
    } else if (asg.wA[p] >= 0.5) {
      asg.labA[p] = a;
      asg.labB[p] = b;
    } else {
      asg.labA[p] = b;
      asg.labB[p] = a;
      asg.wA[p] = 1 - asg.wA[p];
    }
  }
  return { clusters: out, transparentIdx: newT };
}

// ---------- Main entry ----------

/**
 * Reconstruction kernel: small/noisy inputs use the low-pass cubic B-spline (irons out
 * JPEG wobble, halves nodes); HD inputs restored at 1× keep each pixel's exact coverage
 * (Catmull-Rom is the identity at phase 0) so corners stay crisp. Interpolating kernels at
 * 2× on HD were measured worse (third-color specks at edges, lumpy circles).
 */
function reconstructionKernel(w: number, h: number, scale: number): [number, number] {
  if (Math.max(w, h) <= LOW_RES_RESTORE_MAX_DIM) return KERNEL_BC;
  return scale === 1 ? [0, 0.5] : [1 / 3, 1 / 3];
}

/**
 * Mitchell–Netravali (B, C) cubic: (0, 0.5) = Catmull-Rom, (1/3, 1/3) = Mitchell, (1, 0) = B-spline.
 * The cubic B-spline scored best on the low-res benchmark: it irons out JPEG wobble and
 * halves node counts; thin strokes are protected by `boostThinRidges`.
 */
const KERNEL_BC: [number, number] = [1, 0];
function cubicKernel(x: number, B: number, C: number): number {
  x = Math.abs(x);
  if (x < 1) {
    return ((12 - 9 * B - 6 * C) * x ** 3 + (-18 + 12 * B + 6 * C) * x ** 2 + (6 - 2 * B)) / 6;
  }
  if (x < 2) {
    return (
      ((-B - 6 * C) * x ** 3 + (6 * B + 30 * C) * x ** 2 + (-12 * B - 48 * C) * x + (8 * B + 24 * C)) /
      6
    );
  }
  return 0;
}

export function canRestoreArtwork(width: number, height: number): boolean {
  return width >= 8 && height >= 8;
}

/** Restoration output side for a source side (what the tracer will work on). */
export function restoredScaleFor(maxDim: number): number {
  const work = Math.min(maxDim, RESTORE_MAX_WORK_DIM);
  const s = Math.floor(TARGET_MAX_DIM / work);
  if (s >= 2) return Math.min(MAX_SCALE, s);
  // 2× keeps sub-pixel detail (small text, ® marks); beyond ~2048 px the canvas would be
  // too large to trace interactively, and such inputs already carry that detail.
  return work <= 2048 ? 2 : 1;
}

export function restoreLowResArtwork(
  original: AnyCanvas,
  opts: LowResRestoreOptions
): LowResRestoreResult | null {
  if (!canRestoreArtwork(original.width, original.height)) return null;

  let source = original;
  const workScale = artworkWorkingScale(original.width, original.height);
  if (workScale < 1) {
    source = createCanvas(
      Math.max(8, Math.round(original.width * workScale)),
      Math.max(8, Math.round(original.height * workScale))
    );
    const dctx = get2d(source);
    if (!dctx) return null;
    dctx.imageSmoothingEnabled = true;
    dctx.imageSmoothingQuality = 'high';
    dctx.drawImage(original, 0, 0, source.width, source.height);
  }
  const w = source.width;
  const h = source.height;

  const sctx = get2d(source, true);
  if (!sctx) return null;
  const rgba = sctx.getImageData(0, 0, w, h).data;
  const N = w * h;

  const lab = new Float32Array(N * 3);
  const alpha = new Uint8Array(N);
  const opaque = new Uint8Array(N);
  let opaqueCount = 0;
  const slotOf = new Map<number, number>();
  const slot = new Int32Array(N);
  let ulab = new Float32Array(3 * 4096);
  let ucount = 0;
  for (let p = 0; p < N; p++) {
    alpha[p] = rgba[p * 4 + 3];
    const key = (rgba[p * 4] << 16) | (rgba[p * 4 + 1] << 8) | rgba[p * 4 + 2];
    let u = slotOf.get(key);
    if (u === undefined) {
      u = ucount++;
      slotOf.set(key, u);
      if (u * 3 + 3 > ulab.length) {
        const grown = new Float32Array(ulab.length * 2);
        grown.set(ulab);
        ulab = grown;
      }
      toOklab(rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2], ulab, u * 3);
    }
    slot[p] = u;
    lab[p * 3] = ulab[u * 3];
    lab[p * 3 + 1] = ulab[u * 3 + 1];
    lab[p * 3 + 2] = ulab[u * 3 + 2];
    if (alpha[p] >= 250) {
      opaque[p] = 1;
      opaqueCount++;
    }
  }
  const ci: ColorIndex = { slot, ulab, count: ucount };
  if (opaqueCount < 16) return null;

  // 1. Local flatness (max OKLab distance to 8-neighbors), symmetric single pass
  const gradSq = new Float32Array(N);
  const bump = (p: number, q: number) => {
    let d: number;
    if (!opaque[p] || !opaque[q]) {
      d = 1;
    } else {
      const dL = lab[p * 3] - lab[q * 3];
      const dA = lab[p * 3 + 1] - lab[q * 3 + 1];
      const dB = lab[p * 3 + 2] - lab[q * 3 + 2];
      d = dL * dL + dA * dA + dB * dB;
    }
    if (d > gradSq[p]) gradSq[p] = d;
    if (d > gradSq[q]) gradSq[q] = d;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (x + 1 < w) bump(p, p + 1);
      if (y + 1 < h) {
        bump(p, p + w);
        if (x > 0) bump(p, p + w - 1);
        if (x + 1 < w) bump(p, p + w + 1);
      }
    }
  }
  const grad = new Float32Array(N);
  const GRAD_BINS = 2000;
  const gradHist = new Int32Array(GRAD_BINS + 1);
  let gradTotal = 0;
  for (let p = 0; p < N; p++) {
    if (!opaque[p]) {
      grad[p] = Infinity;
      continue;
    }
    const g = Math.sqrt(gradSq[p]);
    grad[p] = g;
    gradHist[Math.min(GRAD_BINS, Math.floor(g * GRAD_BINS))]++;
    gradTotal++;
  }
  const gradQuantile = (q: number) => {
    const target = gradTotal * q;
    let acc = 0;
    for (let i = 0; i <= GRAD_BINS; i++) {
      acc += gradHist[i];
      if (acc >= target) return (i + 0.5) / GRAD_BINS;
    }
    return 1;
  };
  const medianGrad = gradTotal > 0 ? gradQuantile(0.5) : 0.02;
  let flatT = Math.max(0.022, Math.min(0.065, medianGrad * 2.5));

  const flatIdx = new Int32Array(opaqueCount);
  let flatCount = 0;
  const collectFlat = () => {
    flatCount = 0;
    for (let p = 0; p < N; p++) if (opaque[p] && grad[p] <= flatT) flatIdx[flatCount++] = p;
  };
  collectFlat();
  if (flatCount < opaqueCount * 0.08) {
    flatT = Math.max(flatT, gradQuantile(0.35));
    collectFlat();
  }
  if (flatCount < 8) return null;
  const flatMask = new Uint8Array(N);
  for (let i = 0; i < flatCount; i++) flatMask[flatIdx[i]] = 1;

  // 2. Palette from flat interiors
  // Monochrome first resolves the real colors, then collapses them to background + ink.
  const maxColors = opts.monochrome
    ? 8
    : opts.maxColors <= 0
      ? AUTO_MAX_COLORS
      : Math.max(2, Math.min(AUTO_MAX_COLORS, opts.maxColors));
  const isHd = Math.max(w, h) > LOW_RES_RESTORE_MAX_DIM;
  const detailedPalette = Math.max(w, h) > STANDARD_WORK_DIM && opts.maxColors <= 0 && !opts.monochrome;
  const sampleCap = detailedPalette ? 120000 : isHd ? 160000 : 60000;
  const samples = gatherSamples(lab, flatIdx, flatCount, sampleCap);
  let clusters = kmeans(samples, samples.length / 3, Math.min(detailedPalette ? 64 : 48, maxColors + 4), 0x5eed);
  clusters = mergeClusters(clusters, detailedPalette ? 0.038 : 0.055);
  // A real color needs a few dozen flat pixels — an absolute count, so small but real
  // details (orange dots in a 70-logo sheet) survive in big images.
  const sampleStep = flatCount / Math.max(1, samples.length / 3);
  const minSupport = Math.max(3, Math.min((samples.length / 3) * 0.0004, 120 / sampleStep));
  clusters = clusters.filter((c) => c.n >= minSupport);
  clusters.sort((a, b) => b.n - a.n);
  clusters = pruneBlendClusters(clusters, ci, opaque, w, h);
  if (clusters.length > maxColors) clusters = clusters.slice(0, maxColors);
  if (clusters.length === 0) return null;

  const hasTransparency = opaqueCount < N;
  let transparentIdx = clusters.length;

  const betweenRes = isHd ? BETWEEN_RESIDUAL_HD : BETWEEN_RESIDUAL_LOWRES;

  // 3. Mixture assignment (+ recovery of thin-feature colors that have no flat interior)
  let asg = assignMixtures(lab, alpha, w, h, clusters, transparentIdx, flatMask, ci, betweenRes, undefined, isHd);
  // Colors are added one at a time, most extreme first: once the true stroke color is in
  // the palette, its anti-aliased blends with the background become explainable and are
  // no longer mistaken for colors of their own.
  const unexplained = new Int32Array(N);
  for (let round = 0; round < 8 && clusters.length < maxColors; round++) {
    let uc = 0;
    // Clean HD art separates close brand colors (orange vs yellow): tighter threshold
    const unexplainedT = isHd ? 0.05 : 0.075;
    for (let p = 0; p < N; p++) if (opaque[p] && asg.cost[p] > unexplainedT) unexplained[uc++] = p;
    if (uc < Math.max(5, Math.min(N * 0.0015, 300))) break;
    const us = gatherSamples(lab, unexplained, uc, 20000);
    const usCount = us.length / 3;
    const minExtra = Math.max(5, Math.min(N * 0.001, 200)) * (usCount / uc);
    const extra = mergeClusters(kmeans(us, usCount, 6, 0xc0105 + round), 0.06).filter(
      (e) => e.n >= minExtra
    );
    // Greedy, most extreme first; each pick is checked against the palette as updated
    // so far, so blends of a color added in this same round are still rejected.
    const scored = extra.map((e) => {
      let dmin = Infinity;
      for (const c of clusters) dmin = Math.min(dmin, clusterDist(c, e));
      // HD: most extreme first. Small inputs: weigh support too (more robust to noise).
      return { e, score: isHd ? dmin : dmin * Math.sqrt(e.n) };
    });
    scored.sort((x, y) => y.score - x.score);

    // HD: the blend test is spatial (does this color sit between its parents?), which
    // keeps real colors like orange dots or gray text in multi-logo artwork.
    let roundLabels: Int16Array | null = null;
    let ownPixels: Int32Array[] = [];
    if (isHd) {
      roundLabels = Int16Array.from(asg.hard);
      const owner = new Int16Array(uc);
      const counts = new Int32Array(extra.length);
      for (let i = 0; i < uc; i++) {
        const p = unexplained[i];
        let best = 0;
        let bd = Infinity;
        for (let k = 0; k < extra.length; k++) {
          const e = extra[k];
          const d = (lab[p * 3] - e.L) ** 2 + (lab[p * 3 + 1] - e.a) ** 2 + (lab[p * 3 + 2] - e.b) ** 2;
          if (d < bd) {
            bd = d;
            best = k;
          }
        }
        owner[i] = best;
        counts[best]++;
      }
      ownPixels = Array.from(counts, (c) => new Int32Array(c));
      const fill = new Int32Array(extra.length);
      for (let i = 0; i < uc; i++) ownPixels[owner[i]][fill[owner[i]]++] = unexplained[i];
    }

    let added = 0;
    for (const { e } of scored) {
      if (clusters.length >= maxColors) break;
      if (!clusters.every((c) => clusterDist(c, e) >= 0.08)) continue;
      if (roundLabels) {
        const px = ownPixels[extra.indexOf(e)];
        const isBlend = blendParentPairs(e, clusters, 0.05).some(
          ([pa, pb]) => spatialBlendFraction(px, px.length, roundLabels!, w, h, pa, pb) >= SPATIAL_BLEND_MIN
        );
        if (isBlend) continue;
        const idx = clusters.length;
        for (let i = 0; i < px.length; i++) roundLabels[px[i]] = idx;
      } else if (blendResidual(e, clusters) <= 0.05) {
        continue;
      }
      clusters = clusters.concat([e]);
      added++;
      if (!isHd) break; // small inputs: one color per round (blends re-checked next round)
    }
    if (added === 0) break;
    transparentIdx = clusters.length;
    asg = assignMixtures(lab, alpha, w, h, clusters, transparentIdx, flatMask, ci, betweenRes, asg, isHd);
  }

  if (isHd) {
    regularizePureLabels(asg, lab, alpha, w, h, clusters, transparentIdx);
    resolveOrphanStrokes(asg, lab, ci, alpha, flatMask, w, h, clusters);
    // The single-ink model is for small marks and glyphs. Applying it to large
    // achromatic components also explains chrome as ink over white, erasing its shades.
    const maxSmallObjectArea = 2500;
    resolveSmallObjects(asg, lab, alpha, w, h, clusters, transparentIdx, maxSmallObjectArea);
    mergeSmallRegions(asg, w, h, clusters, transparentIdx, 60, 0.13);
  }

  if (opts.monochrome) {
    const mono = collapseToMonochrome(asg, clusters, w, h, transparentIdx);
    if (!mono) return null;
    clusters = mono.clusters;
    transparentIdx = mono.transparentIdx;
  }

  // 4. Thin-feature preservation
  const scale = opts.preserveNativeResolution ? 1 : restoredScaleFor(Math.max(w, h));
  const kb = reconstructionKernel(w, h, scale);
  boostThinRidges(asg, w, h, hasTransparency ? transparentIdx : -1, kb);

  // 5. Smooth coverage super-resolution + argmax + analytic AA
  const palette: [number, number, number][] = clusters.map((c) => fromOklab(c.L, c.a, c.b));
  const K = clusters.length + (hasTransparency ? 1 : 0);
  const palR = new Uint8Array(K + 1);
  const palG = new Uint8Array(K + 1);
  const palB = new Uint8Array(K + 1);
  for (let c = 0; c < clusters.length; c++) {
    palR[c] = palette[c][0];
    palG[c] = palette[c][1];
    palB[c] = palette[c][2];
  }

  const W = w * scale;
  const H = h * scale;

  const canvas = createCanvas(W, H);
  const octx = get2d(canvas, true);
  if (!octx) return null;
  const outImg = octx.createImageData(W, H);
  const out = outImg.data;

  // ~1 px analytic AA ramp: the top-vs-second coverage gap grows ~2/scale per output px
  const aaGain = Math.max(1, scale * 0.25);

  const labelsOut = new Int32Array(W * H);
  const writePixel = (o: number, top: number, second: number, alphaTop: number) => {
    const topT = hasTransparency && top === transparentIdx;
    labelsOut[o >> 2] = topT ? -1 : top;
    const secT = second < 0 || (hasTransparency && second === transparentIdx);
    if (topT) {
      if (second < 0 || secT) {
        out[o + 3] = 0;
        return;
      }
      out[o] = palR[second];
      out[o + 1] = palG[second];
      out[o + 2] = palB[second];
      out[o + 3] = Math.round((1 - alphaTop) * 255);
      return;
    }
    if (secT) {
      out[o] = palR[top];
      out[o + 1] = palG[top];
      out[o + 2] = palB[top];
      out[o + 3] = second < 0 ? 255 : Math.round(alphaTop * 255);
      return;
    }
    const inv = 1 - alphaTop;
    out[o] = Math.round(palR[top] * alphaTop + palR[second] * inv);
    out[o + 1] = Math.round(palG[top] * alphaTop + palG[second] * inv);
    out[o + 2] = Math.round(palB[top] * alphaTop + palB[second] * inv);
    out[o + 3] = 255;
  };

  // At 1× Catmull–Rom evaluates to the original sample. Use the recovered mixture
  // directly instead of rebuilding it from a 4×4 neighborhood with fifteen zero weights.
  if (scale === 1) {
    for (let p = 0; p < N; p++) {
      const a = asg.labA[p];
      const b = asg.labB[p];
      const coverage = asg.wA[p];
      const top = b >= 0 && coverage < 0.5 ? b : a;
      const second = top === a ? b : a;
      const topCoverage = second < 0 ? 1 : Math.max(coverage, 1 - coverage);
      writePixel(p * 4, top, topCoverage >= 0.999 ? -1 : second, topCoverage);
    }
    octx.putImageData(outImg, 0, 0);
    return { canvas, scale, palette, labels: labelsOut, sourcePixels: rgba };
  }

  // Cubic (Mitchell–Netravali family) weights per sub-pixel phase. A slightly
  // low-pass kernel irons out JPEG wobble along edges without blurring corners away.
  const phaseBase = new Int8Array(scale);
  const phaseW = new Float32Array(scale * 4);
  for (let j = 0; j < scale; j++) {
    const u = (j + 0.5) / scale - 0.5;
    const base = Math.floor(u);
    const f = u - base;
    phaseBase[j] = base;
    phaseW[j * 4] = cubicKernel(1 + f, kb[0], kb[1]);
    phaseW[j * 4 + 1] = cubicKernel(f, kb[0], kb[1]);
    phaseW[j * 4 + 2] = cubicKernel(1 - f, kb[0], kb[1]);
    phaseW[j * 4 + 3] = cubicKernel(2 - f, kb[0], kb[1]);
  }

  // A native pixel is "uniform" when its whole 5x5 window is the same pure label
  const pureLabel = new Int16Array(N);
  for (let p = 0; p < N; p++) pureLabel[p] = asg.labB[p] < 0 ? asg.labA[p] : -1;
  const uniform = new Int16Array(N).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = pureLabel[y * w + x];
      if (l < 0) continue;
      let ok = true;
      for (let dy = -2; dy <= 2 && ok; dy++) {
        const yy = Math.max(0, Math.min(h - 1, y + dy));
        for (let dx = -2; dx <= 2; dx++) {
          const xx = Math.max(0, Math.min(w - 1, x + dx));
          if (pureLabel[yy * w + xx] !== l) {
            ok = false;
            break;
          }
        }
      }
      if (ok) uniform[y * w + x] = l;
    }
  }

  const accLab = new Int16Array(40);
  const accVal = new Float32Array(40);
  const accOk = new Uint8Array(40);
  const rowIdx = new Int32Array(4);
  const colIdx = new Int32Array(4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const u = uniform[p];
      if (u >= 0) {
        for (let jy = 0; jy < scale; jy++) {
          let o = ((y * scale + jy) * W + x * scale) * 4;
          for (let jx = 0; jx < scale; jx++, o += 4) writePixel(o, u, -1, 1);
        }
        continue;
      }

      for (let jy = 0; jy < scale; jy++) {
        const by = y + phaseBase[jy] - 1;
        for (let k = 0; k < 4; k++) rowIdx[k] = Math.max(0, Math.min(h - 1, by + k)) * w;
        for (let jx = 0; jx < scale; jx++) {
          const bx = x + phaseBase[jx] - 1;
          for (let k = 0; k < 4; k++) colIdx[k] = Math.max(0, Math.min(w - 1, bx + k));

          let na = 0;
          for (let ky = 0; ky < 4; ky++) {
            const wy = phaseW[jy * 4 + ky];
            for (let kx = 0; kx < 4; kx++) {
              const wxy = wy * phaseW[jx * 4 + kx];
              const q = rowIdx[ky] + colIdx[kx];
              const la = asg.labA[q];
              const lb = asg.labB[q];
              const wa = asg.wA[q];
              // accumulate label A
              let i = 0;
              for (; i < na; i++) if (accLab[i] === la) break;
              if (i === na) {
                accLab[na] = la;
                accVal[na++] = 0;
              }
              accVal[i] += wxy * wa;
              if (lb >= 0) {
                let jb = 0;
                for (; jb < na; jb++) if (accLab[jb] === lb) break;
                if (jb === na) {
                  accLab[na] = lb;
                  accVal[na++] = 0;
                }
                accVal[jb] += wxy * (1 - wa);
              }
            }
          }

          // Only labels carried by the 2x2 nearest source pixels may win: kernel lobes from
          // the outer taps must not paint a third color into an edge (speck artifacts).
          for (let i = 0; i < na; i++) accOk[i] = 0;
          for (let ky = 1; ky <= 2; ky++) {
            for (let kx = 1; kx <= 2; kx++) {
              const q = rowIdx[ky] + colIdx[kx];
              const la = asg.labA[q];
              const lb = asg.labB[q];
              for (let i = 0; i < na; i++) if (accLab[i] === la || accLab[i] === lb) accOk[i] = 1;
            }
          }
          let t1 = -1;
          let t2 = -1;
          for (let i = 0; i < na; i++) {
            if (!accOk[i]) continue;
            if (t1 < 0 || accVal[i] > accVal[t1]) {
              t2 = t1;
              t1 = i;
            } else if (t2 < 0 || accVal[i] > accVal[t2]) {
              t2 = i;
            }
          }
          const o = ((y * scale + jy) * W + x * scale + jx) * 4;
          if (t2 < 0) {
            writePixel(o, accLab[t1], -1, 1);
          } else {
            const d = accVal[t1] - accVal[t2];
            const alphaTop = Math.min(1, 0.5 + d * aaGain);
            writePixel(o, accLab[t1], alphaTop >= 0.999 ? -1 : accLab[t2], alphaTop);
          }
        }
      }
    }
  }

  octx.putImageData(outImg, 0, 0);
  return { canvas, scale, palette, labels: labelsOut };
}
