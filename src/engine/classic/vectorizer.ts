import type { VectorizerParams } from '../presets';
import type { ProcessingProgress } from '../cachedVectorizer';
import { isCompactNeutralMark, cleanCompactMarkLabels, fitCompactPolygon } from '../compactMark';
import { refineCompactPalette } from '../compactPalette';
import { harmonizeCompactRepeats } from '../compactRepeats';
import { fitCompactCurves } from '../compactCurves';
import { fitCompactOpenBowl, fitCompactDShape, exactCompactPolygon } from '../compactPrimitives';
import { traceSharedNeutralRegions } from './sharedRegions';
import {
  fitCappedArch,
  fitStraightCutout,
  fitStraightPanel,
  fitTracedLoop,
  simplifyFittedSegments,
  MarchingWorkspace,
  traceIsoContours,
  type TracePoint,
} from './tracer';
import { createCanvas, get2d, type AnyCanvas } from '../canvas';
import { refineSmallNeutralMark } from './coverageRefiner';
import {
  applyEllipticArcs,
  shapeCommands,
  tryFitEllipse,
  tryFitRoundedRect,
  type FittedShape,
} from '../shapeFit';
import {
  canRestoreArtwork,
  LOW_RES_RESTORE_MAX_DIM,
  STANDARD_WORK_DIM,
  restoreLowResArtwork,
} from './lowResRestore';

export type VectorCommand =
  | { type: 'M'; x: number; y: number }
  | { type: 'L'; x: number; y: number }
  | { type: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { type: 'Z' };

export interface DetectedCircle {
  cx: number;
  cy: number;
  r: number;
  isHole: boolean;
  layerId: string;
}

export interface VectorNodePoint {
  x: number;
  y: number;
  isCorner: boolean;
  isCircleNode?: boolean;
}

export interface VectorLayer {
  id: string;
  index: number;
  hex: string;
  originalHex: string;
  rgb: [number, number, number];
  pathData: string;
  commands: VectorCommand[];
  nonCircleCommands: VectorCommand[];
  circles: DetectedCircle[];
  pathCount: number;
  nodeCount: number;
  pixelCount: number;
  areaPercentage: number;
  visible: boolean;
}

export interface VectorizationStats {
  width: number;
  height: number;
  processWidth: number;
  processHeight: number;
  totalPaths: number;
  totalNodes: number;
  colorCount: number;
  elapsedMs: number;
  svgBytes: number;
  circlesCount: number;
  ellipsesCount: number;
  roundRectsCount: number;
  ellipticArcsCount: number;
  linesCount: number;
  cornersCount: number;
  curvesCount: number;
  sharedRegionCount: number;
  coverageRefined: boolean;
}

export interface VectorizationResult {
  svgString: string;
  layers: VectorLayer[];
  stats: VectorizationStats;
  nodes: VectorNodePoint[];
  wireframePaths: string[];
}

interface OklabColor {
  L: number;
  a: number;
  b: number;
}

interface BackgroundInfo {
  lab: OklabColor;
  rgb: [number, number, number];
  hasChromaticLayers: boolean;
}

// ---------- Color Space Conversions (sRGB -> Linear -> OKLab) ----------

const SRGB_TO_LINEAR_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const v = i / 255;
  SRGB_TO_LINEAR_LUT[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function srgbToLinear(c: number): number {
  const ci = c | 0;
  if (ci === c && ci >= 0 && ci <= 255) return SRGB_TO_LINEAR_LUT[ci];
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function rgbToOklab(r: number, g: number, b: number): OklabColor {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function oklabDistSq(c1: OklabColor, c2: OklabColor): number {
  const dL = c1.L - c2.L;
  const da = c1.a - c2.a;
  const db = c1.b - c2.b;
  return dL * dL + da * da + db * db;
}

function linearToSrgb255(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  const v = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}

function oklabToRgb(c: OklabColor): [number, number, number] {
  const l_ = c.L + 0.3963377774 * c.a + 0.2158037573 * c.b;
  const m_ = c.L - 0.1055613458 * c.a - 0.0638541728 * c.b;
  const s_ = c.L - 0.0894841775 * c.a - 1.291485548 * c.b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return [linearToSrgb255(lr), linearToSrgb255(lg), linearToSrgb255(lb)];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    ((1 << 24) + (clamp(r) << 16) + (clamp(g) << 8) + clamp(b))
      .toString(16)
      .slice(1)
      .toUpperCase()
  );
}

// ---------- Stage 1: Edge-Preserving Smooth & Background Detection ----------

const BILATERAL_SIGMA_SQ = 2 * 24 * 24;
const BILATERAL_LUT = new Float32Array(12200);
for (let i = 0; i < BILATERAL_LUT.length; i++) {
  BILATERAL_LUT[i] = Math.exp(-(i * 16) / BILATERAL_SIGMA_SQ);
}

function applyEdgePreservingSmooth(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  iterations: number
): Uint8ClampedArray {
  if (iterations <= 0) return src;

  let current = new Uint8ClampedArray(src);
  let next = new Uint8ClampedArray(src.length);

  for (let iter = 0; iter < iterations; iter++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const r0 = current[idx];
        const g0 = current[idx + 1];
        const b0 = current[idx + 2];
        const a0 = current[idx + 3];

        if (a0 < 16) {
          next[idx] = r0;
          next[idx + 1] = g0;
          next[idx + 2] = b0;
          next[idx + 3] = a0;
          continue;
        }

        let wSum = 0;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;

            const nIdx = (ny * w + nx) * 4;
            if (current[nIdx + 3] < 64) continue;

            const dr = current[nIdx] - r0;
            const dg = current[nIdx + 1] - g0;
            const db = current[nIdx + 2] - b0;
            const distSq = dr * dr + dg * dg + db * db;
            if (distSq > 7000) continue;

            const spatialWeight = dx === 0 && dy === 0 ? 1.5 : dx === 0 || dy === 0 ? 1.0 : 0.7;
            const weight = spatialWeight * BILATERAL_LUT[distSq >> 4];

            wSum += weight;
            rSum += current[nIdx] * weight;
            gSum += current[nIdx + 1] * weight;
            bSum += current[nIdx + 2] * weight;
          }
        }

        if (wSum > 0) {
          next[idx] = Math.round(rSum / wSum);
          next[idx + 1] = Math.round(gSum / wSum);
          next[idx + 2] = Math.round(bSum / wSum);
          next[idx + 3] = a0;
        } else {
          next[idx] = r0;
          next[idx + 1] = g0;
          next[idx + 2] = b0;
          next[idx + 3] = a0;
        }
      }
    }
    const tmp = current;
    current = next;
    next = tmp;
  }

  return current;
}

/**
 * Tightens soft/upscaled low-resolution edges by nudging each pixel toward local min/max
 * within its 3x3 neighborhood. Strictly clamped to [min3x3, max3x3] so zero overshoot halos form.
 */
function applyClampedEdgeSharpen(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  amount: number
): void {
  if (amount <= 0 || w < 3 || h < 3) return;
  const src = new Uint8ClampedArray(rgba);

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = (row + x) * 4;
      if (src[idx + 3] < 64) continue;

      let sumR = 0,
        sumG = 0,
        sumB = 0,
        cnt = 0;
      let minR = 255,
        minG = 255,
        minB = 255;
      let maxR = 0,
        maxG = 0,
        maxB = 0;

      for (let dy = -1; dy <= 1; dy++) {
        const nRow = (y + dy) * w;
        for (let dx = -1; dx <= 1; dx++) {
          const nIdx = (nRow + x + dx) * 4;
          if (src[nIdx + 3] < 64) continue;
          const r = src[nIdx];
          const g = src[nIdx + 1];
          const b = src[nIdx + 2];
          sumR += r;
          sumG += g;
          sumB += b;
          cnt++;
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
          if (g < minG) minG = g;
          if (g > maxG) maxG = g;
          if (b < minB) minB = b;
          if (b > maxB) maxB = b;
        }
      }

      if (cnt < 3) continue;
      const avgR = sumR / cnt;
      const avgG = sumG / cnt;
      const avgB = sumB / cnt;

      const sr = Math.round(src[idx] + amount * (src[idx] - avgR));
      const sg = Math.round(src[idx + 1] + amount * (src[idx + 1] - avgG));
      const sb = Math.round(src[idx + 2] + amount * (src[idx + 2] - avgB));

      rgba[idx] = sr < minR ? minR : sr > maxR ? maxR : sr;
      rgba[idx + 1] = sg < minG ? minG : sg > maxG ? maxG : sg;
      rgba[idx + 2] = sb < minB ? minB : sb > maxB ? maxB : sb;
    }
  }
}

function isBackgroundPixelMatch(
  r: number,
  g: number,
  b: number,
  lab: OklabColor,
  bgR: number,
  bgG: number,
  bgB: number,
  bgLab: OklabColor,
  tolSq: number
): boolean {
  if (oklabDistSq(lab, bgLab) <= tolSq) return true;
  // Near pure black, OKLab cube-root luminance exaggerates minor JPEG/WebP compression noise
  if (bgLab.L < 0.26) {
    const dr = r - bgR;
    const dg = g - bgG;
    const db = b - bgB;
    const srgbDistSq = dr * dr + dg * dg + db * db;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (srgbDistSq <= 18 * 18 && chroma <= 12 && oklabDistSq(lab, bgLab) <= 0.145 * 0.145) {
      return true;
    }
  }
  return false;
}

function detectAndRemoveBackground(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  transparentMask: Uint8Array,
  preserveInteriorFills = false
): BackgroundInfo | null {
  // Restored / flat artwork repeats few RGB values: memoize the OKLab conversion
  const labCache = new Map<number, OklabColor>();
  const labOf = (r: number, g: number, b: number): OklabColor => {
    if ((r | 0) !== r || (g | 0) !== g || (b | 0) !== b) return rgbToOklab(r, g, b);
    const key = ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
    let v = labCache.get(key);
    if (v === undefined) {
      v = rgbToOklab(r, g, b);
      if (labCache.size < 1 << 20) labCache.set(key, v);
    }
    return v;
  };
  const borderPixels: number[] = [];

  for (let x = 0; x < w; x++) {
    borderPixels.push(x);
    if (h > 1) borderPixels.push((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    borderPixels.push(y * w);
    if (w > 1) borderPixels.push(y * w + (w - 1));
  }

  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
  let opaqueBorderCount = 0;

  for (const p of borderPixels) {
    if (transparentMask[p]) continue;
    opaqueBorderCount++;
    const i = p * 4;
    const key = `${rgba[i] >> 3}-${rgba[i + 1] >> 3}-${rgba[i + 2] >> 3}`;
    const entry = buckets.get(key);
    if (entry) {
      entry.count++;
      entry.r += rgba[i];
      entry.g += rgba[i + 1];
      entry.b += rgba[i + 2];
    } else {
      buckets.set(key, { count: 1, r: rgba[i], g: rgba[i + 1], b: rgba[i + 2] });
    }
  }

  if (opaqueBorderCount === 0) return null;

  let bestBucket: { count: number; r: number; g: number; b: number } | null = null;
  for (const entry of buckets.values()) {
    if (!bestBucket || entry.count > bestBucket.count) {
      bestBucket = entry;
    }
  }

  if (!bestBucket || bestBucket.count < borderPixels.length * 0.2) return null;

  const bgR = bestBucket.r / bestBucket.count;
  const bgG = bestBucket.g / bestBucket.count;
  const bgB = bestBucket.b / bestBucket.count;
  const bgLab = labOf(bgR, bgG, bgB);

  const totalPixels = w * h;

  // Detect whether foreground contains chromatic layers vs achromatic/monochrome logos & typography
  let opaqueSampleCount = 0;
  let chromaticCount = 0;
  const sampleStep = Math.max(1, Math.floor(totalPixels / 12000));
  for (let p = 0; p < totalPixels; p += sampleStep) {
    if (transparentMask[p]) continue;
    const pi = p * 4;
    if (rgba[pi + 3] < 128) continue;
    const r = rgba[pi];
    const g = rgba[pi + 1];
    const b = rgba[pi + 2];
    const lab = labOf(r, g, b);
    if (isBackgroundPixelMatch(r, g, b, lab, bgR, bgG, bgB, bgLab, 0.032 * 0.032)) continue;
    opaqueSampleCount++;
    const rgbSpread = Math.max(r, g, b) - Math.min(r, g, b);
    if (rgbSpread >= 24 && lab.a * lab.a + lab.b * lab.b >= 0.008) {
      chromaticCount++;
    }
  }
  const hasChromaticLayers = opaqueSampleCount > 0 && chromaticCount >= opaqueSampleCount * 0.02;

  const tolSq = hasChromaticLayers ? 0.032 * 0.032 : 0.085 * 0.085;
  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let head = 0;
  let tail = 0;

  for (const p of borderPixels) {
    if (transparentMask[p] || visited[p]) continue;
    const i = p * 4;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const lab = labOf(r, g, b);
    if (isBackgroundPixelMatch(r, g, b, lab, bgR, bgG, bgB, bgLab, tolSq)) {
      visited[p] = 1;
      transparentMask[p] = 1;
      queue[tail++] = p;
    }
  }

  while (head < tail) {
    const curr = queue[head++];
    const cx = curr % w;
    const cy = (curr - cx) / w;

    for (let dir = 0; dir < 4; dir++) {
      let n = -1;
      if (dir === 0 && cx > 0) n = curr - 1;
      else if (dir === 1 && cx < w - 1) n = curr + 1;
      else if (dir === 2 && cy > 0) n = curr - w;
      else if (dir === 3 && cy < h - 1) n = curr + w;
      if (n < 0 || visited[n] || transparentMask[n]) continue;
      visited[n] = 1;
      const ni = n * 4;
      const r = rgba[ni];
      const g = rgba[ni + 1];
      const b = rgba[ni + 2];
      const lab = labOf(r, g, b);
      if (isBackgroundPixelMatch(r, g, b, lab, bgR, bgG, bgB, bgLab, tolSq)) {
        transparentMask[n] = 1;
        queue[tail++] = n;
      }
    }
  }

  if (preserveInteriorFills && hasChromaticLayers) {
    // In illustrations, enclosed whites are paint; only the exterior flood is background.
    return { lab: bgLab, rgb: [bgR, bgG, bgB], hasChromaticLayers };
  }
  if (!hasChromaticLayers) {
    // In achromatic/monochrome artwork on a solid background, any enclosed counter (O, R, A, e, B)
    // matching the background color is background space.
    const achromaticBgTolSq = 0.2 * 0.2;
    for (let p = 0; p < totalPixels; p++) {
      if (transparentMask[p]) continue;
      const pi = p * 4;
      const lab = labOf(rgba[pi], rgba[pi + 1], rgba[pi + 2]);
      if (oklabDistSq(lab, bgLab) <= achromaticBgTolSq) {
        transparentMask[p] = 1;
      }
    }
  } else {
    // In chromatic artwork, hollow out only enclosed counters that match bgLab closely,
    // preserving large intentional white rings/letters inside badges (Isotipo Cupertino, Sello Tipografico).
    const counterTolSq = bgLab.L < 0.26 ? 0.145 * 0.145 : 0.095 * 0.095;
    const exactCounterBgSq = bgLab.L < 0.26 ? 0.095 * 0.095 : 0.02 * 0.02;
    const highContrastCounterBgSq = bgLab.L < 0.26 ? 0.095 * 0.095 : 0.055 * 0.055;
    const maxChromaticCounterArea = Math.round(totalPixels * (bgLab.L < 0.26 ? 0.025 : 0.012));

    for (let start = 0; start < totalPixels; start++) {
      if (visited[start] || transparentMask[start]) continue;
      const si = start * 4;
      const startDistSq = oklabDistSq(labOf(rgba[si], rgba[si + 1], rgba[si + 2]), bgLab);
      visited[start] = 1;
      if (startDistSq > counterTolSq) continue;

      head = 0;
      tail = 0;
      queue[tail++] = start;
      let minBgDistSq = startDistSq;
      let barrierDistSum = 0;
      let barrierCount = 0;

      while (head < tail) {
        const curr = queue[head++];
        const cx = curr % w;
        const cy = (curr - cx) / w;

        for (let dir = 0; dir < 4; dir++) {
          let n = -1;
          if (dir === 0 && cx > 0) n = curr - 1;
          else if (dir === 1 && cx < w - 1) n = curr + 1;
          else if (dir === 2 && cy > 0) n = curr - w;
          else if (dir === 3 && cy < h - 1) n = curr + w;
          if (n < 0 || transparentMask[n]) continue;

          const ni = n * 4;
          const nDistSq = oklabDistSq(labOf(rgba[ni], rgba[ni + 1], rgba[ni + 2]), bgLab);
          if (nDistSq <= counterTolSq) {
            if (!visited[n]) {
              visited[n] = 1;
              queue[tail++] = n;
              if (nDistSq < minBgDistSq) minBgDistSq = nDistSq;
            }
          } else {
            barrierDistSum += nDistSq;
            barrierCount++;
          }
        }
      }

      const isHighContrastCutout =
        minBgDistSq <= highContrastCounterBgSq &&
        barrierCount > 0 &&
        barrierDistSum / barrierCount >= 0.075;
      if (
        tail <= maxChromaticCounterArea &&
        (minBgDistSq <= exactCounterBgSq || isHighContrastCutout)
      ) {
        for (let k = 0; k < tail; k++) {
          transparentMask[queue[k]] = 1;
        }
      }
    }
  }

  return {
    lab: bgLab,
    rgb: [bgR, bgG, bgB],
    hasChromaticLayers,
  };
}

// ---------- Stage 2: Perceptual OKLab Quantization + Edge De-Aliasing ----------

interface QuantizedResult {
  labels: Int32Array;
  palette: [number, number, number][];
}

function projectOntoOklabSegment(
  p: OklabColor,
  a: OklabColor,
  b: OklabColor
): { t: number; perpSq: number } | null {
  const vx = b.L - a.L;
  const vy = b.a - a.a;
  const vz = b.b - a.b;
  const lenSq = vx * vx + vy * vy + vz * vz;
  if (lenSq < 1e-6) return null;
  const t = ((p.L - a.L) * vx + (p.a - a.a) * vy + (p.b - a.b) * vz) / lenSq;
  const pL = a.L + t * vx;
  const pA = a.a + t * vy;
  const pB = a.b + t * vz;
  const perpSq = (p.L - pL) * (p.L - pL) + (p.a - pA) * (p.a - pA) + (p.b - pB) * (p.b - pB);
  return { t, perpSq };
}

function assignLabelsFromCentroids(
  rgba: Uint8ClampedArray,
  opaqueIndices: number[],
  centroids: OklabColor[],
  labels: Int32Array
): void {
  const k = centroids.length;
  const labCache = new Map<number, number>();
  for (let idx = 0; idx < opaqueIndices.length; idx++) {
    const p = opaqueIndices[idx];
    if (labels[p] === -2) continue;
    const i = p * 4;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const rgbKey = (r << 16) | (g << 8) | b;

    let bestC = labCache.get(rgbKey);
    if (bestC === undefined) {
      const lab = rgbToOklab(r, g, b);
      let bestD = Infinity;
      bestC = 0;
      for (let c = 0; c < k; c++) {
        const d = oklabDistSq(lab, centroids[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      labCache.set(rgbKey, bestC);
    }
    labels[p] = bestC;
  }
}

/**
 * Merges adjacent OKLab clusters that split a continuous smooth gradient (e.g. shaded logos)
 * while keeping crisp flat-color boundaries untouched.
 */
function mergeGradientSplitCentroids(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  transparentMask: Uint8Array,
  opaqueIndices: number[],
  labels: Int32Array,
  centroids: OklabColor[]
): OklabColor[] {
  let active = centroids.map((c) => ({ ...c }));

  for (let pass = 0; pass < 3 && active.length > 1; pass++) {
    const k = active.length;
    const counts = new Int32Array(k);
    for (let idx = 0; idx < opaqueIndices.length; idx++) {
      const l = labels[opaqueIndices[idx]];
      if (l >= 0 && l < k) counts[l]++;
    }

    const pairCount = k * k;
    const edgeStepSum = new Float64Array(pairCount);
    const spanDistSum = new Float64Array(pairCount);
    const edgeCount = new Int32Array(pairCount);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        const a = labels[p];
        if (a < 0) continue;

        if (x + 1 < w) {
          const q = p + 1;
          const b = labels[q];
          if (b >= 0 && b !== a) {
            const pIn = x > 0 && labels[p - 1] === a ? p - 1 : p;
            const qIn = x + 2 < w && labels[q + 1] === b ? q + 1 : q;
            if (!transparentMask[p] && !transparentMask[q] && !transparentMask[pIn] && !transparentMask[qIn]) {
              const p0 = p * 4;
              const q0 = q * 4;
              const stepD = Math.sqrt(
                oklabDistSq(
                  rgbToOklab(rgba[p0], rgba[p0 + 1], rgba[p0 + 2]),
                  rgbToOklab(rgba[q0], rgba[q0 + 1], rgba[q0 + 2])
                )
              );
              const pi = pIn * 4;
              const qi = qIn * 4;
              const d = Math.sqrt(
                oklabDistSq(
                  rgbToOklab(rgba[pi], rgba[pi + 1], rgba[pi + 2]),
                  rgbToOklab(rgba[qi], rgba[qi + 1], rgba[qi + 2])
                )
              );
              const u = Math.min(a, b);
              const v = Math.max(a, b);
              const slot = u * k + v;
              edgeStepSum[slot] += stepD;
              spanDistSum[slot] += d;
              edgeCount[slot]++;
            }
          }
        }

        if (y + 1 < h) {
          const q = p + w;
          const b = labels[q];
          if (b >= 0 && b !== a) {
            const pIn = y > 0 && labels[p - w] === a ? p - w : p;
            const qIn = y + 2 < h && labels[q + w] === b ? q + w : q;
            if (!transparentMask[p] && !transparentMask[q] && !transparentMask[pIn] && !transparentMask[qIn]) {
              const p0 = p * 4;
              const q0 = q * 4;
              const stepD = Math.sqrt(
                oklabDistSq(
                  rgbToOklab(rgba[p0], rgba[p0 + 1], rgba[p0 + 2]),
                  rgbToOklab(rgba[q0], rgba[q0 + 1], rgba[q0 + 2])
                )
              );
              const pi = pIn * 4;
              const qi = qIn * 4;
              const d = Math.sqrt(
                oklabDistSq(
                  rgbToOklab(rgba[pi], rgba[pi + 1], rgba[pi + 2]),
                  rgbToOklab(rgba[qi], rgba[qi + 1], rgba[qi + 2])
                )
              );
              const u = Math.min(a, b);
              const v = Math.max(a, b);
              const slot = u * k + v;
              edgeStepSum[slot] += stepD;
              spanDistSum[slot] += d;
              edgeCount[slot]++;
            }
          }
        }
      }
    }

    interface MergeCand {
      u: number;
      v: number;
      distSq: number;
    }
    const candidates: MergeCand[] = [];
    for (let u = 0; u < k; u++) {
      if (counts[u] === 0) continue;
      for (let v = u + 1; v < k; v++) {
        if (counts[v] === 0) continue;
        const slot = u * k + v;
        if (edgeCount[slot] < 6) continue;

        const cu = active[u];
        const cv = active[v];
        const distSq = oklabDistSq(cu, cv);
        if (distSq >= 0.026) continue;

        const chrU = Math.hypot(cu.a, cu.b);
        const chrV = Math.hypot(cv.a, cv.b);
        if (chrU > 0.04 && chrV > 0.04) {
          const cosSim = (cu.a * cv.a + cu.b * cv.b) / (chrU * chrV);
          if (cosSim < 0.72) continue;
        }

        const meanEdgeStep = edgeStepSum[slot] / edgeCount[slot];
        const meanSpanDist = spanDistSum[slot] / edgeCount[slot];
        const centroidDist = Math.sqrt(distSq);

        if (meanEdgeStep < centroidDist * 0.45 && meanSpanDist < centroidDist * 0.78) {
          candidates.push({ u, v, distSq });
          continue;
        }

        // Bimodal valley check: continuous gradients populate the middle [0.22, 0.78] bridge
        // between centroids, whereas distinct flat fills pile tightly near 0 and 1.
        let totalProj = 0;
        let bridgeCount = 0;
        const projStep = Math.max(1, Math.floor(opaqueIndices.length / 6000));
        const maxPerpSq = Math.max(0.0004, distSq * 0.6);
        for (let idx = 0; idx < opaqueIndices.length; idx += projStep) {
          const p = opaqueIndices[idx];
          const pl = labels[p];
          if (pl !== u && pl !== v) continue;
          const pi = p * 4;
          if (rgba[pi + 3] < 200) continue;
          const lab = rgbToOklab(rgba[pi], rgba[pi + 1], rgba[pi + 2]);
          const proj = projectOntoOklabSegment(lab, cu, cv);
          if (!proj || proj.perpSq > maxPerpSq) continue;
          totalProj++;
          if (proj.t >= 0.22 && proj.t <= 0.78) {
            bridgeCount++;
          }
        }

        if (
          totalProj >= 18 &&
          (bridgeCount >= totalProj * 0.16 ||
            (bridgeCount >= totalProj * 0.1 && meanEdgeStep < centroidDist * 0.62))
        ) {
          candidates.push({ u, v, distSq });
        }
      }
    }

    if (candidates.length === 0) break;
    candidates.sort((a, b) => a.distSq - b.distSq);

    const parent = new Int32Array(k);
    for (let i = 0; i < k; i++) parent[i] = i;
    const findRoot = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };

    let mergedAny = false;
    for (const cand of candidates) {
      const ru = findRoot(cand.u);
      const rv = findRoot(cand.v);
      if (ru === rv) continue;
      // Only chain pairs that stay within same-shade perceptual distance
      if (oklabDistSq(active[ru], active[rv]) >= 0.028) continue;

      const totalW = counts[ru] + counts[rv];
      if (totalW <= 0) continue;
      const keep = counts[ru] >= counts[rv] ? ru : rv;
      const drop = keep === ru ? rv : ru;
      active[keep] = {
        L: (active[ru].L * counts[ru] + active[rv].L * counts[rv]) / totalW,
        a: (active[ru].a * counts[ru] + active[rv].a * counts[rv]) / totalW,
        b: (active[ru].b * counts[ru] + active[rv].b * counts[rv]) / totalW,
      };
      counts[keep] = totalW;
      counts[drop] = 0;
      parent[drop] = keep;
      mergedAny = true;
    }

    if (!mergedAny) break;

    const nextActive: OklabColor[] = [];
    const oldToNew = new Int32Array(k).fill(-1);
    for (let i = 0; i < k; i++) {
      const root = findRoot(i);
      if (oldToNew[root] < 0 && counts[root] > 0) {
        oldToNew[root] = nextActive.length;
        nextActive.push(active[root]);
      }
      oldToNew[i] = oldToNew[root];
    }

    active = nextActive;
    assignLabelsFromCentroids(rgba, opaqueIndices, active, labels);
  }

  return active;
}

/**
 * Eliminates thin minor clusters formed purely by anti-aliasing or compression halos
 * between two larger neighboring layers (or a layer and removed background).
 */
function pruneBoundaryTransitionHalos(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  opaqueIndices: number[],
  labels: Int32Array,
  centroids: OklabColor[],
  bgLab: OklabColor | null
): OklabColor[] {
  const k = centroids.length;
  if (k <= 1) return centroids;

  const totalOpaque = opaqueIndices.length;
  const bgSlot = k;
  const stride = bgLab ? k + 1 : k;
  const totalCount = new Int32Array(k);
  const interiorCount = new Int32Array(k);
  const touches = new Int32Array(k * stride);
  const totalTouches = new Int32Array(k);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      const c = labels[p];
      if (c < 0 || c >= k) continue;
      totalCount[c]++;

      let same = 0;
      let neighCount = 0;
      const nIndices = [
        x > 0 ? p - 1 : -1,
        x + 1 < w ? p + 1 : -1,
        y > 0 ? p - w : -1,
        y + 1 < h ? p + w : -1,
      ];
      for (const np of nIndices) {
        if (np < 0) continue;
        neighCount++;
        const nl = labels[np];
        if (nl === c) {
          same++;
        } else if (nl >= 0 && nl < k) {
          touches[c * stride + nl]++;
          totalTouches[c]++;
        } else if (nl < 0 && bgLab) {
          touches[c * stride + bgSlot]++;
          totalTouches[c]++;
        }
      }
      if (same === neighCount && neighCount === 4) {
        interiorCount[c]++;
      }
    }
  }

  const pruned = new Uint8Array(k);
  const targetA = new Int32Array(k).fill(-1);
  const targetB = new Int32Array(k).fill(-1);

  const order = Array.from({ length: k }, (_, i) => i).sort(
    (a, b) => totalCount[a] - totalCount[b]
  );

  for (const c of order) {
    if (totalCount[c] <= 0 || totalCount[c] >= totalOpaque * 0.08) continue;
    if (interiorCount[c] / totalCount[c] >= 0.42) continue;
    if (totalTouches[c] === 0) continue;

    let best1 = -1;
    let cnt1 = 0;
    let best2 = -1;
    let cnt2 = 0;

    for (let n = 0; n < stride; n++) {
      if (n === c) continue;
      if (n < k && (pruned[n] || totalCount[n] <= totalCount[c] * 1.35)) continue;
      const t = touches[c * stride + n];
      if (t > cnt1) {
        cnt2 = cnt1;
        best2 = best1;
        cnt1 = t;
        best1 = n;
      } else if (t > cnt2) {
        cnt2 = t;
        best2 = n;
      }
    }

    if (best1 < 0 || best2 < 0) continue;
    if (cnt1 + cnt2 < totalTouches[c] * 0.62) continue;

    const lab1 = best1 === bgSlot ? bgLab! : centroids[best1];
    const lab2 = best2 === bgSlot ? bgLab! : centroids[best2];
    const proj = projectOntoOklabSegment(centroids[c], lab1, lab2);
    if (proj && proj.t > 0.04 && proj.t < 0.96 && proj.perpSq <= 0.0026) {
      pruned[c] = 1;
      targetA[c] = best1;
      targetB[c] = best2;
    }
  }

  // Pass B: Multi-neighbor background-rim fringe pruning.
  // When a thin pale/off-background halo (e.g. WebP/JPEG AA ring around multiple colored logos)
  // touches background plus several foreground layers, no single fg pair holds >=62% of touches.
  // Re-split those border-only rim pixels locally between bgLab and their adjacent foreground layer.
  if (bgLab) {
    const fgCentroidRgb = centroids.map((c) => c);
    for (const c of order) {
      if (pruned[c] || totalCount[c] <= 0) continue;
      if (interiorCount[c] / totalCount[c] >= 0.36) continue;
      if (totalTouches[c] === 0) continue;

      const bgTouches = touches[c * stride + bgSlot];
      const fgTouches = totalTouches[c] - bgTouches;
      if (bgTouches < totalTouches[c] * 0.22 || fgTouches < totalTouches[c] * 0.14) continue;

      const cBgDistSq = oklabDistSq(centroids[c], bgLab);
      const isVeryNearBg = cBgDistSq <= 0.08 * 0.08 && totalCount[c] < totalOpaque * 0.22;

      let alignedFgTouches = 0;
      let weightedFgBgDistSq = 0;
      if (!isVeryNearBg) {
        if (totalCount[c] >= totalOpaque * 0.18) continue;
        for (let fg = 0; fg < k; fg++) {
          if (fg === c || pruned[fg]) continue;
          const tCount = touches[c * stride + fg];
          if (tCount <= 0) continue;
          const fgBgDistSq = oklabDistSq(fgCentroidRgb[fg], bgLab);
          if (fgBgDistSq <= cBgDistSq * 1.35) continue;
          const proj = projectOntoOklabSegment(centroids[c], fgCentroidRgb[fg], bgLab);
          if (proj && proj.t > 0.03 && proj.t < 0.99 && proj.perpSq <= 0.0085) {
            alignedFgTouches += tCount;
            weightedFgBgDistSq += fgBgDistSq * tCount;
          }
        }
        if (alignedFgTouches < fgTouches * 0.65 || weightedFgBgDistSq === 0) continue;
      }

      pruned[c] = 1;
      targetA[c] = bgSlot;
      targetB[c] = -2; // Sentinel: resolve each pixel locally against its neighboring foreground label
    }
  }

  let anyPruned = false;
  for (let c = 0; c < k; c++) {
    if (pruned[c]) {
      anyPruned = true;
      break;
    }
  }
  if (!anyPruned) return centroids;

  const active: OklabColor[] = [];
  const remap = new Int32Array(k).fill(-1);
  for (let c = 0; c < k; c++) {
    if (!pruned[c]) {
      remap[c] = active.length;
      active.push(centroids[c]);
    }
  }
  if (active.length === 0) return centroids;

  // Snapshot original labels so multi-neighbor halo re-splitting inspects uncorrupted neighbors
  const origLabels = new Int32Array(labels);

  // Re-assign pixels belonging to pruned halo clusters directly to one of their parent layers (or bg)
  for (let idx = 0; idx < opaqueIndices.length; idx++) {
    const p = opaqueIndices[idx];
    const oldL = origLabels[p];
    if (oldL < 0 || oldL >= k) continue;
    if (!pruned[oldL]) {
      labels[p] = remap[oldL];
      continue;
    }

    const i = p * 4;
    const lab = rgbToOklab(rgba[i], rgba[i + 1], rgba[i + 2]);
    const aSlot = targetA[oldL];
    const bSlot = targetB[oldL];

    if (bSlot === -2 && bgLab) {
      // Find nearest surviving foreground neighbor in a 3x3 window (fallback to most-touched fg)
      const x = p % w;
      const y = (p - x) / w;
      let localFg = -1;
      let bestDistSq = Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const nl = origLabels[ny * w + nx];
          if (nl >= 0 && nl < k && !pruned[nl]) {
            const dSq = oklabDistSq(lab, centroids[nl]);
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              localFg = nl;
            }
          }
        }
      }
      if (localFg < 0) {
        let bestT = 0;
        for (let fg = 0; fg < k; fg++) {
          if (!pruned[fg] && touches[oldL * stride + fg] > bestT) {
            bestT = touches[oldL * stride + fg];
            localFg = fg;
          }
        }
      }
      if (localFg < 0) {
        labels[p] = -1;
      } else {
        const fgRgb = oklabToRgb(centroids[localFg]);
        const bgRgb = oklabToRgb(bgLab);
        const cov = unmixPairCoverage(rgba[i], rgba[i + 1], rgba[i + 2], fgRgb, bgRgb);
        labels[p] = cov < 0.44 ? -1 : remap[localFg];
      }
      continue;
    }

    const labA = aSlot === bgSlot ? bgLab! : centroids[aSlot];
    const labB = bSlot === bgSlot ? bgLab! : centroids[bSlot];

    const pickSlot = oklabDistSq(lab, labA) <= oklabDistSq(lab, labB) ? aSlot : bSlot;
    labels[p] = pickSlot === bgSlot ? -1 : remap[pickSlot];
  }

  return active;
}

function isSameDarkNeutralCentroid(c1: OklabColor, c2: OklabColor): boolean {
  if (c1.L >= 0.22 || c2.L >= 0.22) return false;
  const chr1 = Math.hypot(c1.a, c1.b);
  const chr2 = Math.hypot(c2.a, c2.b);
  return chr1 <= 0.025 && chr2 <= 0.025 && Math.abs(c1.L - c2.L) <= 0.145;
}

/**
 * Peels outer <48% coverage anti-aliased / WebP-fringe pixels adjacent to removed background
 * so multi-color contours align at their true 50% sub-pixel edge and palette swatches stay pure.
 */
function peelBackgroundAntiAliasFringe(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  opaqueIndices: number[],
  labels: Int32Array,
  centroids: OklabColor[],
  bgLab: OklabColor
): void {
  const k = centroids.length;
  if (k === 0) return;

  const total = w * h;
  const bgDistMap = new Float32Array(total);
  for (let idx = 0; idx < opaqueIndices.length; idx++) {
    const p = opaqueIndices[idx];
    if (labels[p] < 0) continue;
    const i = p * 4;
    if (rgba[i + 3] < 128) continue;
    bgDistMap[p] = oklabDistSq(rgbToOklab(rgba[i], rgba[i + 1], rgba[i + 2]), bgLab);
  }

  // Separable 5x5 local peak contrast from background protects faint thin strokes (FWHM ridge guard)
  const hMax = new Float32Array(total);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 2);
      const x1 = Math.min(w - 1, x + 2);
      let m = 0;
      for (let xx = x0; xx <= x1; xx++) {
        const v = bgDistMap[row + xx];
        if (v > m) m = v;
      }
      hMax[row + x] = m;
    }
  }
  const peakBgDistMap = new Float32Array(total);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 2);
    const y1 = Math.min(h - 1, y + 2);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const v = hMax[yy * w + x];
        if (v > m) m = v;
      }
      peakBgDistMap[row + x] = m;
    }
  }

  const centroidRgbs = centroids.map((cent) => oklabToRgb(cent));
  const bgRgb = oklabToRgb(bgLab);

  for (let pass = 0; pass < 2; pass++) {
    const toPeel: number[] = [];
    for (let idx = 0; idx < opaqueIndices.length; idx++) {
      const p = opaqueIndices[idx];
      const c = labels[p];
      if (c < 0 || c >= k) continue;

      const x = p % w;
      const y = (p - x) / w;
      const touchesBg =
        (x > 0 && labels[p - 1] < 0) ||
        (x + 1 < w && labels[p + 1] < 0) ||
        (y > 0 && labels[p - w] < 0) ||
        (y + 1 < h && labels[p + w] < 0);
      if (!touchesBg) continue;

      const lL = x > 0 ? labels[p - 1] : -1;
      const lR = x + 1 < w ? labels[p + 1] : -1;
      const lU = y > 0 ? labels[p - w] : -1;
      const lD = y + 1 < h ? labels[p + w] : -1;
      // Preserve 1px thin lettering hairlines and 3-way foreground color seams
      const touchesOtherFg =
        (lL >= 0 && lL !== c) ||
        (lR >= 0 && lR !== c) ||
        (lU >= 0 && lU !== c) ||
        (lD >= 0 && lD !== c);
      if (touchesOtherFg) continue;
      const isThinRidge = (lL !== c && lR !== c) || (lU !== c && lD !== c);
      if (isThinRidge) continue;

      const i = p * 4;
      const pxLab = rgbToOklab(rgba[i], rgba[i + 1], rgba[i + 2]);
      const dBgSq = oklabDistSq(pxLab, bgLab);
      const localPeak = peakBgDistMap[p];
      // Squared OKLab distance >= 0.26 * peak (~0.51 amplitude) means pixel sits on the thin stroke itself
      if (localPeak > 0 && dBgSq >= localPeak * 0.26) continue;

      const srgbCov = unmixPairCoverage(rgba[i], rgba[i + 1], rgba[i + 2], centroidRgbs[c], bgRgb);
      if (srgbCov >= 0.44) continue;

      const proj = projectOntoOklabSegment(pxLab, centroids[c], bgLab);
      if (proj && proj.t > 0.48 && proj.perpSq <= 0.0085) {
        toPeel.push(p);
      }
    }
    if (toPeel.length === 0) break;
    for (let i = 0; i < toPeel.length; i++) {
      labels[toPeel[i]] = -1;
    }
  }
}

/**
 * Prevents neutral anti-aliased thin strokes (e.g. black hairlines on white) from being stolen
 * by unrelated global chromatic/pastel centroids (e.g. Steel Blue elsewhere in the canvas),
 * restricting edge transitions to centroids with genuine flat core support nearby.
 */
function regularizeLabelsByLocalSupport(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  opaqueIndices: number[],
  labels: Int32Array,
  centroids: OklabColor[],
  bgLab: OklabColor | null
): void {
  const k = centroids.length;
  if (k < 2) return;

  const centroidChroma = new Float64Array(k);
  for (let c = 0; c < k; c++) {
    centroidChroma[c] = Math.hypot(centroids[c].a, centroids[c].b);
  }
  const bgAchromatic = !bgLab || Math.hypot(bgLab.a, bgLab.b) <= 0.035;

  const tileSize = 12;
  const gw = Math.ceil(w / tileSize);
  const gh = Math.ceil(h / tileSize);
  const tileCore = new Int32Array(gw * gh * k);
  const total = w * h;
  const coreMask = new Uint8Array(total);

  for (let idx = 0; idx < opaqueIndices.length; idx++) {
    const p = opaqueIndices[idx];
    const c = labels[p];
    if (c < 0 || c >= k) continue;

    const x = p % w;
    const y = (p - x) / w;
    if (x <= 0 || x >= w - 1 || y <= 0 || y >= h - 1) continue;

    const i = p * 4;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const iL = (p - 1) * 4;
    const iR = (p + 1) * 4;
    const iU = (p - w) * 4;
    const iD = (p + w) * 4;
    const grad =
      Math.abs(rgba[iL] - r) +
      Math.abs(rgba[iL + 1] - g) +
      Math.abs(rgba[iL + 2] - b) +
      Math.abs(rgba[iR] - r) +
      Math.abs(rgba[iR + 1] - g) +
      Math.abs(rgba[iR + 2] - b) +
      Math.abs(rgba[iU] - r) +
      Math.abs(rgba[iU + 1] - g) +
      Math.abs(rgba[iU + 2] - b) +
      Math.abs(rgba[iD] - r) +
      Math.abs(rgba[iD + 1] - g) +
      Math.abs(rgba[iD + 2] - b);
    if (grad > 28) continue;

    const lab = rgbToOklab(r, g, b);
    const pxChroma = Math.hypot(lab.a, lab.b);
    if (Math.abs(pxChroma - centroidChroma[c]) > 0.022) continue;
    if (oklabDistSq(lab, centroids[c]) > 0.01) continue;

    coreMask[p] = 1;
    const cell = (Math.floor(y / tileSize) * gw + Math.floor(x / tileSize)) * k + c;
    tileCore[cell]++;
  }

  const hasTightCoreIn9x9 = (px: number, py: number, cand: number): boolean => {
    const x0 = Math.max(0, px - 4);
    const x1 = Math.min(w - 1, px + 4);
    const y0 = Math.max(0, py - 4);
    const y1 = Math.min(h - 1, py + 4);
    let hits = 0;
    for (let yy = y0; yy <= y1; yy++) {
      const row = yy * w;
      for (let xx = x0; xx <= x1; xx++) {
        const q = row + xx;
        if (coreMask[q] && labels[q] === cand) {
          hits++;
          if (hits >= 5) return true;
        }
      }
    }
    return false;
  };

  const localCounts = new Int32Array(k);
  const nextLabels = new Int32Array(labels);

  for (let idx = 0; idx < opaqueIndices.length; idx++) {
    const p = opaqueIndices[idx];
    if (coreMask[p]) continue;
    const c = labels[p];
    if (c < 0 || c >= k) continue;

    const pi = p * 4;
    const pxLab = rgbToOklab(rgba[pi], rgba[pi + 1], rgba[pi + 2]);
    const pxChroma = Math.hypot(pxLab.a, pxLab.b);
    const isNeutralEdge = bgAchromatic && pxChroma <= 0.052;

    const x = p % w;
    const y = (p - x) / w;
    const gx = Math.floor(x / tileSize);
    const gy = Math.floor(y / tileSize);

    localCounts.fill(0);
    const gy0 = Math.max(0, gy - 1);
    const gy1 = Math.min(gh - 1, gy + 1);
    const gx0 = Math.max(0, gx - 1);
    const gx1 = Math.min(gw - 1, gx + 1);
    for (let ty = gy0; ty <= gy1; ty++) {
      for (let tx = gx0; tx <= gx1; tx++) {
        const base = (ty * gw + tx) * k;
        for (let cand = 0; cand < k; cand++) {
          localCounts[cand] += tileCore[base + cand];
        }
      }
    }

    const currentSupported = localCounts[c] >= 4;
    const currentTight = hasTightCoreIn9x9(x, y, c);
    const currentForbidden = isNeutralEdge && centroidChroma[c] >= 0.025 && !currentTight;

    if (currentSupported && !currentForbidden) continue;

    let bestCand = -1;
    let bestDist = Infinity;
    for (let cand = 0; cand < k; cand++) {
      if (cand === c || localCounts[cand] < 4) continue;
      if (isNeutralEdge && centroidChroma[cand] >= 0.025 && !hasTightCoreIn9x9(x, y, cand)) {
        continue;
      }
      const d = oklabDistSq(pxLab, centroids[cand]);
      if (d < bestDist) {
        bestDist = d;
        bestCand = cand;
      }
    }

    if (bestCand < 0 && isNeutralEdge && currentForbidden) {
      for (let cand = 0; cand < k; cand++) {
        if (cand === c || centroidChroma[cand] >= 0.025) continue;
        if (localCounts[cand] === 0 && centroids[cand].L >= 0.48) continue;
        const d = oklabDistSq(pxLab, centroids[cand]);
        if (d < bestDist) {
          bestDist = d;
          bestCand = cand;
        }
      }
      if (bestCand >= 0) {
        nextLabels[p] = bestCand;
      }
      continue;
    }

    if (bestCand >= 0 && (pxChroma < 0.055 || bestDist <= 0.045)) {
      nextLabels[p] = bestCand;
    }
  }

  labels.set(nextLabels);
}

/** Preserve distinct solid fills in small, already-flat artwork. */
function quantizeFlatArtwork(
  rgba: Uint8ClampedArray, w: number, h: number,
  transparentMask: Uint8Array, bgInfo: BackgroundInfo | null
): QuantizedResult | null {
  if (w * h > 1_000_000 || w < 8 || h < 8) return null;
  const keyAt = (p: number) => (rgba[p * 4] << 16) | (rgba[p * 4 + 1] << 8) | rgba[p * 4 + 2];
  const interiors = new Map<number, number>();
  let flat = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (rgba[p * 4 + 3] !== 255) return null;
      const color = keyAt(p);
      if (keyAt(p - 1) !== color || keyAt(p + 1) !== color || keyAt(p - w) !== color || keyAt(p + w) !== color) continue;
      interiors.set(color, (interiors.get(color) ?? 0) + 1);
      flat++;
    }
  }
  if (flat < w * h * 0.82) return null;
  const colors = [...interiors].filter(([, count]) => count >= 8).sort((a, b) => b[1] - a[1]);
  if (colors.length < 2 || colors.length > 24) return null;
  const keys = new Map(colors.map(([color], index) => [color, index]));
  const palette: [number, number, number][] = colors.map(([color]) => [color >> 16, (color >> 8) & 255, color & 255]);
  const labels = new Int32Array(w * h);
  let foreground = 0, supported = 0;
  for (let p = 0; p < labels.length; p++) {
    if (rgba[p * 4 + 3] !== 255) return null;
    const key = keyAt(p);
    const exact = keys.get(key);
    if (key !== colors[0][0]) {
      foreground++;
      if (exact !== undefined) supported++;
    }
    if (exact !== undefined) { labels[p] = exact; continue; }
    let best = 0, difference = Infinity;
    for (let c = 0; c < palette.length; c++) {
      const rgb = palette[c], i = p * 4;
      const distance = (rgba[i] - rgb[0]) ** 2 + (rgba[i + 1] - rgb[1]) ** 2 + (rgba[i + 2] - rgb[2]) ** 2;
      if (distance < difference) { difference = distance; best = c; }
    }
    labels[p] = best;
  }
  if (supported < foreground * 0.82) return null;
  // The exterior background is removed by connectivity. Identical colors in
  // enclosed rings or lettering remain separate, intentional fills.
  transparentMask.fill(0);
  if (bgInfo) {
    const background = palette.findIndex(rgb => rgb.every((channel, i) => Math.abs(channel - bgInfo.rgb[i]) <= 3));
    if (background >= 0) {
      const queue = new Int32Array(labels.length);
      let head = 0, size = 0;
      const visit = (p: number) => {
        if (labels[p] !== background) return;
        labels[p] = -1;
        transparentMask[p] = 1;
        queue[size++] = p;
      };
      for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
      for (let y = 1; y < h - 1; y++) { visit(y * w); visit(y * w + w - 1); }
      while (head < size) {
        const p = queue[head++], x = p % w;
        if (x > 0) visit(p - 1);
        if (x < w - 1) visit(p + 1);
        if (p >= w) visit(p - w);
        if (p < labels.length - w) visit(p + w);
      }
    }
  }
  return { labels, palette };
}

function quantizeColors(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  transparentMask: Uint8Array,
  params: VectorizerParams,
  bgInfo: BackgroundInfo | null = null
): QuantizedResult {
  if (!params.monochromeMode && params.colorCount === 0 && params.preBlur === 0) {
    const flat = quantizeFlatArtwork(rgba, w, h, transparentMask, bgInfo);
    if (flat) return flat;
  }
  const totalPixels = w * h;
  const opaqueIndices: number[] = [];
  for (let i = 0; i < totalPixels; i++) {
    if (!transparentMask[i]) opaqueIndices.push(i);
  }

  const labels = new Int32Array(totalPixels);
  labels.fill(-1);

  if (opaqueIndices.length === 0) {
    return { labels, palette: [] };
  }

  if (params.monochromeMode) {
    const lumas = new Float32Array(opaqueIndices.length);
    const hist = new Int32Array(256);
    for (let k = 0; k < opaqueIndices.length; k++) {
      const i = opaqueIndices[k] * 4;
      const lab = rgbToOklab(rgba[i], rgba[i + 1], rgba[i + 2]);
      lumas[k] = lab.L;
      const bin = Math.max(0, Math.min(255, Math.round(lab.L * 255)));
      hist[bin]++;
    }

    const totalWeight = opaqueIndices.length;
    let sumTotal = 0;
    for (let t = 0; t < 256; t++) sumTotal += t * hist[t];

    let sumB = 0;
    let wB = 0;
    let maxVar = -1;
    let thresholdBin = 128;

    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = totalWeight - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sumTotal - sumB) / wF;
      const varBetween = wB * wF * (mB - mF) * (mB - mF);
      if (varBetween > maxVar) {
        maxVar = varBetween;
        thresholdBin = t;
      }
    }

    const thresholdL = thresholdBin / 255;
    let rDark = 0,
      gDark = 0,
      bDark = 0,
      cDark = 0;
    let rLight = 0,
      gLight = 0,
      bLight = 0,
      cLight = 0;

    for (let k = 0; k < opaqueIndices.length; k++) {
      const p = opaqueIndices[k];
      const i = p * 4;
      if (lumas[k] <= thresholdL || maxVar < 12) {
        labels[p] = 0;
        rDark += rgba[i];
        gDark += rgba[i + 1];
        bDark += rgba[i + 2];
        cDark++;
      } else {
        if (params.removeBg) {
          labels[p] = -1;
        } else {
          labels[p] = 1;
          rLight += rgba[i];
          gLight += rgba[i + 1];
          bLight += rgba[i + 2];
          cLight++;
        }
      }
    }

    const palette: [number, number, number][] = [];
    if (cDark > 0) {
      palette.push([rDark / cDark, gDark / cDark, bDark / cDark]);
    } else {
      palette.push([29, 29, 31]);
    }
    if (!params.removeBg && cLight > 0) {
      palette.push([rLight / cLight, gLight / cLight, bLight / cLight]);
    }
    return { labels, palette };
  }

  const bgLab = bgInfo?.lab ?? null;
  const isAchromaticWithBg = bgInfo !== null && !bgInfo.hasChromaticLayers;

  // Prefer flat low-gradient interior pixels with full alpha for K-Means++ seeding so AA/compression fringes do not steal palette slots
  const maxSamples = 6500;
  const step = Math.max(1, Math.floor(opaqueIndices.length / maxSamples));
  const tightFlatLabs: OklabColor[] = [];
  const flatLabs: OklabColor[] = [];
  const opaqueSampleLabs: OklabColor[] = [];
  const allSampleLabs: OklabColor[] = [];

  for (let k = 0; k < opaqueIndices.length; k += step) {
    const p = opaqueIndices[k];
    const i = p * 4;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    const lab = rgbToOklab(r, g, b);
    allSampleLabs.push(lab);
    if (a >= 230) opaqueSampleLabs.push(lab);

    if (isAchromaticWithBg && bgLab && oklabDistSq(lab, bgLab) <= 0.32 * 0.32) {
      continue;
    }
    const x = p % w;
    const y = (p - x) / w;
    if (bgLab && oklabDistSq(lab, bgLab) <= 0.055 * 0.055) {
      const hasFlatInterior = params.presetId === 'illustration' && bgInfo?.hasChromaticLayers && a >= 230 &&
        x > 0 && x + 1 < w && y > 0 && y + 1 < h &&
        [p - 1, p + 1, p - w, p + w].every(n => !transparentMask[n] &&
          Math.abs(rgba[n * 4] - r) + Math.abs(rgba[n * 4 + 1] - g) + Math.abs(rgba[n * 4 + 2] - b) <= 6);
      if (!hasFlatInterior) continue;
    }
    if (a >= 230 && x > 1 && x < w - 2 && y > 1 && y < h - 2) {
      const iL = (p - 1) * 4;
      const iR = (p + 1) * 4;
      const iU = (p - w) * 4;
      const iD = (p + w) * 4;
      const grad =
        Math.abs(rgba[iL] - r) +
        Math.abs(rgba[iL + 1] - g) +
        Math.abs(rgba[iL + 2] - b) +
        Math.abs(rgba[iR] - r) +
        Math.abs(rgba[iR + 1] - g) +
        Math.abs(rgba[iR + 2] - b) +
        Math.abs(rgba[iU] - r) +
        Math.abs(rgba[iU + 1] - g) +
        Math.abs(rgba[iU + 2] - b) +
        Math.abs(rgba[iD] - r) +
        Math.abs(rgba[iD + 1] - g) +
        Math.abs(rgba[iD + 2] - b);
      const nearBgBorder =
        transparentMask[p - 1] ||
        transparentMask[p + 1] ||
        transparentMask[p - w] ||
        transparentMask[p + w] ||
        transparentMask[p - w - 1] ||
        transparentMask[p - w + 1] ||
        transparentMask[p + w - 1] ||
        transparentMask[p + w + 1] ||
        transparentMask[p - 2] ||
        transparentMask[p + 2] ||
        transparentMask[p - 2 * w] ||
        transparentMask[p + 2 * w];
      if (
        grad <= 46 &&
        rgba[iL + 3] >= 230 &&
        rgba[iR + 3] >= 230 &&
        rgba[iU + 3] >= 230 &&
        rgba[iD + 3] >= 230 &&
        !nearBgBorder
      ) {
        flatLabs.push(lab);
        if (grad <= 28) tightFlatLabs.push(lab);
      }
    }
  }

  const minFlatTarget = Math.min(80, allSampleLabs.length * 0.08);
  const sampleLabs =
    tightFlatLabs.length >= minFlatTarget
      ? tightFlatLabs
      : flatLabs.length >= minFlatTarget
        ? flatLabs
        : opaqueSampleLabs.length >= 30
          ? opaqueSampleLabs
          : allSampleLabs;

  const targetK = Math.max(1, Math.min(params.colorCount > 0 ? params.colorCount : 16, sampleLabs.length));
  const centroids: OklabColor[] = [];

  let firstIdx = Math.floor(sampleLabs.length / 2);
  let bestScore = -1;
  for (let i = 0; i < sampleLabs.length; i++) {
    const c = sampleLabs[i];
    const score = bgLab ? oklabDistSq(c, bgLab) : c.a * c.a + c.b * c.b;
    if (score > bestScore) {
      bestScore = score;
      firstIdx = i;
    }
  }
  centroids.push({ ...sampleLabs[firstIdx] });

  const minDists = new Float64Array(sampleLabs.length);
  minDists.fill(Infinity);
  const minCentroidSepSq = isAchromaticWithBg ? 0.015 : 0.0014;

  for (let c = 1; c < targetK; c++) {
    const last = centroids[c - 1];
    let farthestIdx = 0;
    let farthestDist = -1;

    for (let i = 0; i < sampleLabs.length; i++) {
      const d = oklabDistSq(sampleLabs[i], last);
      if (d < minDists[i]) minDists[i] = d;
      if (minDists[i] > farthestDist) {
        farthestDist = minDists[i];
        farthestIdx = i;
      }
    }

    if (farthestDist < minCentroidSepSq) break;
    centroids.push({ ...sampleLabs[farthestIdx] });
  }

  const kCount = centroids.length;
  const assignments = new Int32Array(sampleLabs.length);

  for (let iter = 0; iter < 10; iter++) {
    const sumL = new Float64Array(kCount);
    const sumA = new Float64Array(kCount);
    const sumB = new Float64Array(kCount);
    const counts = new Int32Array(kCount);
    let changed = false;

    for (let i = 0; i < sampleLabs.length; i++) {
      const s = sampleLabs[i];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < kCount; c++) {
        const d = oklabDistSq(s, centroids[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (assignments[i] !== bestC) {
        assignments[i] = bestC;
        changed = true;
      }
      sumL[bestC] += s.L;
      sumA[bestC] += s.a;
      sumB[bestC] += s.b;
      counts[bestC]++;
    }

    for (let c = 0; c < kCount; c++) {
      if (counts[c] > 0) {
        centroids[c].L = sumL[c] / counts[c];
        centroids[c].a = sumA[c] / counts[c];
        centroids[c].b = sumB[c] / counts[c];
      }
    }
    if (!changed) break;
  }

  let activeCentroids: OklabColor[] = [];
  for (const c of centroids) {
    const duplicate = activeCentroids.some(
      (existing) => oklabDistSq(existing, c) < 0.0008 || isSameDarkNeutralCentroid(existing, c)
    );
    if (!duplicate) activeCentroids.push(c);
  }

  // On strictly achromatic artwork, minor gray ramp centroids along [coreInk, bg] are pure AA transitions
  if (isAchromaticWithBg && bgLab !== null && activeCentroids.length > 1) {
    const activeCounts = new Int32Array(activeCentroids.length);
    for (let i = 0; i < sampleLabs.length; i++) {
      const s = sampleLabs[i];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < activeCentroids.length; c++) {
        const d = oklabDistSq(s, activeCentroids[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      activeCounts[bestC]++;
    }

    let maxSampleCount = 0;
    let topIdx = 0;
    for (let c = 0; c < activeCentroids.length; c++) {
      if (activeCounts[c] > maxSampleCount) {
        maxSampleCount = activeCounts[c];
        topIdx = c;
      }
    }

    const coreForeground: OklabColor[] = [];
    for (let c = 0; c < activeCentroids.length; c++) {
      if (
        (activeCounts[c] >= sampleLabs.length * 0.1 || c === topIdx) &&
        oklabDistSq(activeCentroids[c], bgLab) >= 0.05
      ) {
        coreForeground.push(activeCentroids[c]);
      }
    }

    if (coreForeground.length > 0) {
      const filtered: OklabColor[] = [];
      for (let c = 0; c < activeCentroids.length; c++) {
        const cm = activeCentroids[c];
        let isAaTransition = false;
        if (c !== topIdx) {
          for (const cfg of coreForeground) {
            const proj = projectOntoOklabSegment(cm, cfg, bgLab);
            if (proj && proj.t > 0.03 && proj.t < 0.98 && proj.perpSq <= 0.006) {
              isAaTransition = true;
              break;
            }
          }
        }
        if (!isAaTransition) filtered.push(cm);
      }
      if (filtered.length > 0) {
        activeCentroids = filtered;
      }
    }
  }

  assignLabelsFromCentroids(rgba, opaqueIndices, activeCentroids, labels);
  regularizeLabelsByLocalSupport(rgba, w, h, opaqueIndices, labels, activeCentroids, bgLab);
  activeCentroids = mergeGradientSplitCentroids(
    rgba,
    w,
    h,
    transparentMask,
    opaqueIndices,
    labels,
    activeCentroids
  );
  activeCentroids = pruneBoundaryTransitionHalos(
    rgba,
    w,
    h,
    opaqueIndices,
    labels,
    activeCentroids,
    bgLab
  );
  if (bgLab !== null && !isAchromaticWithBg) {
    peelBackgroundAntiAliasFringe(rgba, w, h, opaqueIndices, labels, activeCentroids, bgLab);
  }

  const finalK = activeCentroids.length;
  const sumR = new Float64Array(finalK);
  const sumG = new Float64Array(finalK);
  const sumB = new Float64Array(finalK);
  const counts = new Int32Array(finalK);

  for (let idx = 0; idx < opaqueIndices.length; idx++) {
    const p = opaqueIndices[idx];
    const bestC = labels[p];
    if (bestC < 0 || bestC >= finalK) continue;

    const i = p * 4;
    if (rgba[i + 3] < 220) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];

    // Weight palette color averaging toward interior/strong pixels on achromatic logos so AA ramps don't wash out ink color
    if (isAchromaticWithBg && bgLab) {
      const dBg = oklabDistSq(rgbToOklab(r, g, b), bgLab);
      if (dBg >= 0.15) {
        sumR[bestC] += r;
        sumG[bestC] += g;
        sumB[bestC] += b;
        counts[bestC]++;
      }
    } else {
      sumR[bestC] += r;
      sumG[bestC] += g;
      sumB[bestC] += b;
      counts[bestC]++;
    }
  }

  // Fallback if a subtle pastel or semi-transparent cluster had all pixels skipped
  for (let idx = 0; idx < opaqueIndices.length; idx++) {
    const p = opaqueIndices[idx];
    const c = labels[p];
    if (c >= 0 && c < finalK && counts[c] === 0) {
      const i = p * 4;
      sumR[c] += rgba[i];
      sumG[c] += rgba[i + 1];
      sumB[c] += rgba[i + 2];
      counts[c]++;
    }
  }

  const palette: [number, number, number][] = [];
  const remap = new Int32Array(finalK).fill(-1);

  for (let c = 0; c < finalK; c++) {
    if (counts[c] > 0) {
      remap[c] = palette.length;
      palette.push([sumR[c] / counts[c], sumG[c] / counts[c], sumB[c] / counts[c]]);
    }
  }

  for (let idx = 0; idx < opaqueIndices.length; idx++) {
    const p = opaqueIndices[idx];
    const l = labels[p];
    labels[p] = l >= 0 && l < finalK ? remap[l] : -1;
  }

  return { labels, palette };
}

function isLightnessBetween(lMid: number, lA: number, lB: number): boolean {
  const lo = Math.min(lA, lB);
  const hi = Math.max(lA, lB);
  return lMid > lo + 0.03 && lMid < hi - 0.03;
}

function isWarmCoolMonotonicFringe(
  cLab: OklabColor,
  fgLab: OklabColor,
  bgLab: OklabColor
): boolean {
  if (!isLightnessBetween(cLab.L, fgLab.L, bgLab.L)) return false;
  const fgChromaSq = fgLab.a * fgLab.a + fgLab.b * fgLab.b;
  if (fgChromaSq < 0.06 * 0.06) return false;
  const cChromaSq = cLab.a * cLab.a + cLab.b * cLab.b;
  if (cChromaSq <= 0.04 * 0.04) return true;
  return cLab.a * fgLab.a + cLab.b * fgLab.b > 0;
}

/**
 * Returns `-2` when no de-aliasing replacement applies; returns `-1` for removed background
 * or a valid palette index `>= 0` for a foreground layer.
 */
function findDeAliasReplacement(
  a: number,
  b: number,
  c: number,
  pr: number,
  pg: number,
  pb: number,
  palette: [number, number, number][],
  paletteLabs: OklabColor[],
  bgInfo: BackgroundInfo | null
): number {
  if (a === b || a === c || b === c) return -2;
  if (a < 0 && b < 0) return -2;

  let ca: [number, number, number];
  let cb: [number, number, number];
  let labA: OklabColor;
  let labB: OklabColor;
  let monotonicChromaticEdge = false;

  if (a >= 0 && b >= 0) {
    ca = palette[a];
    cb = palette[b];
    labA = paletteLabs[a];
    labB = paletteLabs[b];
  } else {
    if (!bgInfo) return -2;
    const fgIdx = a >= 0 ? a : b;
    const projC = projectOntoOklabSegment(paletteLabs[c], paletteLabs[fgIdx], bgInfo.lab);
    const strictSegment =
      projC !== null && projC.t > 0.04 && projC.t < 0.96 && projC.perpSq <= 0.0045;
    if (!strictSegment) {
      if (!isWarmCoolMonotonicFringe(paletteLabs[c], paletteLabs[fgIdx], bgInfo.lab)) {
        return -2;
      }
      monotonicChromaticEdge = true;
    }
    ca = palette[fgIdx];
    cb = bgInfo.rgb;
    labA = paletteLabs[fgIdx];
    labB = bgInfo.lab;
  }

  if (monotonicChromaticEdge) {
    const pLab = rgbToOklab(pr, pg, pb);
    if (!isLightnessBetween(pLab.L, labA.L, labB.L)) return -2;
    const fgLabel = a >= 0 ? a : b;
    return oklabDistSq(pLab, labA) <= oklabDistSq(pLab, labB) ? fgLabel : -1;
  }

  const vx = cb[0] - ca[0];
  const vy = cb[1] - ca[1];
  const vz = cb[2] - ca[2];
  const lenSq = vx * vx + vy * vy + vz * vz;
  if (lenSq < 360) return -2;

  const t = ((pr - ca[0]) * vx + (pg - ca[1]) * vy + (pb - ca[2]) * vz) / lenSq;
  if (t < 0.04 || t > 0.96) return -2;

  const projR = ca[0] + t * vx;
  const projG = ca[1] + t * vy;
  const projB = ca[2] + t * vz;
  const distToSegSq =
    (pr - projR) * (pr - projR) +
    (pg - projG) * (pg - projG) +
    (pb - projB) * (pb - projB);

  if (distToSegSq < 2400) {
    const pLab = rgbToOklab(pr, pg, pb);
    return oklabDistSq(pLab, labA) <= oklabDistSq(pLab, labB) ? (a >= 0 ? a : b) : (a < 0 || b < 0 ? -1 : b);
  }
  return -2;
}

function deAliasLabelBoundaries(
  labels: Int32Array,
  rgba: Uint8ClampedArray,
  palette: [number, number, number][],
  w: number,
  h: number,
  bgInfo: BackgroundInfo | null
): void {
  if (palette.length === 0) return;

  const paletteLabs = palette.map(([r, g, b]) => rgbToOklab(r, g, b));
  const nextLabels = new Int32Array(labels);
  const neigh = new Int32Array(8);

  for (let pass = 0; pass < 2; pass++) {
    nextLabels.set(labels);

    for (let y = 1; y < h - 1; y++) {
      const rowOff = y * w;
      for (let x = 1; x < w - 1; x++) {
        const p = rowOff + x;
        const c = labels[p];

        const lL = labels[p - 1];
        const lR = labels[p + 1];
        const lU = labels[p - w];
        const lD = labels[p + w];

        if (c < 0) {
          // Fill single-pixel background pinholes surrounded on >= 6 of 8 neighbors by one foreground color
          const sameBgCross =
            (lL < 0 ? 1 : 0) + (lR < 0 ? 1 : 0) + (lU < 0 ? 1 : 0) + (lD < 0 ? 1 : 0);
          if (sameBgCross === 0) {
            neigh[0] = labels[p - w - 1];
            neigh[1] = lU;
            neigh[2] = labels[p - w + 1];
            neigh[3] = lL;
            neigh[4] = lR;
            neigh[5] = labels[p + w - 1];
            neigh[6] = lD;
            neigh[7] = labels[p + w + 1];
            let bestFg = -1;
            let bestFgCount = 0;
            for (let i = 0; i < 8; i++) {
              const cand = neigh[i];
              if (cand < 0) continue;
              let cnt = 1;
              for (let j = i + 1; j < 8; j++) {
                if (neigh[j] === cand) cnt++;
              }
              if (cnt > bestFgCount) {
                bestFgCount = cnt;
                bestFg = cand;
              }
            }
            if (bestFg >= 0 && bestFgCount >= 6) {
              nextLabels[p] = bestFg;
            }
          }
          continue;
        }

        const sameCross =
          (lL === c ? 1 : 0) + (lR === c ? 1 : 0) + (lU === c ? 1 : 0) + (lD === c ? 1 : 0);

        if (sameCross >= 3) continue;

        if (palette.length >= 2) {
          const pi = p * 4;
          const pr = rgba[pi];
          const pg = rgba[pi + 1];
          const pb = rgba[pi + 2];

          let replacement = findDeAliasReplacement(
            lL,
            lR,
            c,
            pr,
            pg,
            pb,
            palette,
            paletteLabs,
            bgInfo
          );
          if (replacement === -2) {
            replacement = findDeAliasReplacement(lU, lD, c, pr, pg, pb, palette, paletteLabs, bgInfo);
          }
          if (replacement === -2) {
            const lLU = labels[p - w - 1];
            const lRD = labels[p + w + 1];
            replacement = findDeAliasReplacement(
              lLU,
              lRD,
              c,
              pr,
              pg,
              pb,
              palette,
              paletteLabs,
              bgInfo
            );
          }
          if (replacement === -2) {
            const lRU = labels[p - w + 1];
            const lLD = labels[p + w - 1];
            replacement = findDeAliasReplacement(
              lRU,
              lLD,
              c,
              pr,
              pg,
              pb,
              palette,
              paletteLabs,
              bgInfo
            );
          }
          // Catch 1px-thin AA pixels along diagonal fg-vs-bg edges (e.g. Playboy gray AA stealing Apple grey)
          if (replacement === -2 && bgInfo && sameCross <= 1) {
            neigh[0] = labels[p - w - 1];
            neigh[1] = lU;
            neigh[2] = labels[p - w + 1];
            neigh[3] = lL;
            neigh[4] = lR;
            neigh[5] = labels[p + w - 1];
            neigh[6] = lD;
            neigh[7] = labels[p + w + 1];
            let hasBgNeigh = false;
            let bestFg = -1;
            let bestFgCnt = 0;
            for (let i = 0; i < 8; i++) {
              const cand = neigh[i];
              if (cand < 0) {
                hasBgNeigh = true;
                continue;
              }
              if (cand === c) continue;
              let cnt = 1;
              for (let j = i + 1; j < 8; j++) {
                if (neigh[j] === cand) cnt++;
              }
              if (cnt > bestFgCnt) {
                bestFgCnt = cnt;
                bestFg = cand;
              }
            }
            if (hasBgNeigh && bestFg >= 0 && bestFgCnt >= 2) {
              replacement = findDeAliasReplacement(
                bestFg,
                -1,
                c,
                pr,
                pg,
                pb,
                palette,
                paletteLabs,
                bgInfo
              );
            }
          }

          if (replacement !== -2) {
            nextLabels[p] = replacement;
            continue;
          }
        }

        if (sameCross === 0) {
          neigh[0] = labels[p - w - 1];
          neigh[1] = lU;
          neigh[2] = labels[p - w + 1];
          neigh[3] = lL;
          neigh[4] = lR;
          neigh[5] = labels[p + w - 1];
          neigh[6] = lD;
          neigh[7] = labels[p + w + 1];

          let bestL = c;
          let bestCount = 0;
          for (let i = 0; i < 8; i++) {
            const cand = neigh[i];
            let cnt = 1;
            for (let j = i + 1; j < 8; j++) {
              if (neigh[j] === cand) cnt++;
            }
            if (cnt > bestCount || (cnt === bestCount && cand >= 0 && bestL < 0)) {
              bestCount = cnt;
              bestL = cand;
            }
          }
          if ((bestL >= 0 && bestCount >= 4) || (bestL < 0 && bestCount >= 6)) {
            nextLabels[p] = bestL;
          }
        }
      }
    }

    labels.set(nextLabels);
  }
}

/**
 * Dissolves thin 1-2px AA boundary ribbons (e.g. light-gray AA patches stuck beside black "adidas" letters
 * when another logo owns a metallic gray swatch) that are sandwiched between one foreground layer and bg.
 */
function pruneThinSandwichedComponents(
  labels: Int32Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  minArea: number,
  palette: [number, number, number][],
  bgInfo: BackgroundInfo | null
): void {
  const k = palette.length;
  if (!bgInfo || k < 2) return;

  const paletteLabs = palette.map(([r, g, b]) => rgbToOklab(r, g, b));
  const bgLab = bgInfo.lab;
  const total = w * h;
  const maxCompArea = Math.max(minArea * 28, Math.round(total * 0.0018));
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const fgTouchCounts = new Int32Array(k);

  for (let start = 0; start < total; start++) {
    const c = labels[start];
    if (c < 0 || visited[start]) continue;

    let head = 0;
    let tail = 0;
    let interior = 0;
    let bgTouches = 0;
    let totalPerim = 0;
    fgTouchCounts.fill(0);

    visited[start] = 1;
    queue[tail++] = start;

    while (head < tail) {
      const curr = queue[head++];
      const cx = curr % w;
      const cy = (curr - cx) / w;

      let same = 0;
      for (let dir = 0; dir < 4; dir++) {
        let n = -1;
        if (dir === 0 && cx > 0) n = curr - 1;
        else if (dir === 1 && cx + 1 < w) n = curr + 1;
        else if (dir === 2 && cy > 0) n = curr - w;
        else if (dir === 3 && cy + 1 < h) n = curr + w;
        if (n < 0) continue;
        const nl = labels[n];
        if (nl === c) {
          same++;
          if (!visited[n]) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        } else {
          totalPerim++;
          if (nl < 0) bgTouches++;
          else if (nl < k) fgTouchCounts[nl]++;
        }
      }
      if (same === 4) interior++;
    }

    if (tail < 2 || tail > maxCompArea || totalPerim === 0) continue;
    const interiorRatio = interior / tail;
    if (interiorRatio >= 0.28) continue;
    if (bgTouches < totalPerim * 0.24) continue;

    let domFg = -1;
    let domFgTouches = 0;
    for (let j = 0; j < k; j++) {
      if (j !== c && fgTouchCounts[j] > domFgTouches) {
        domFgTouches = fgTouchCounts[j];
        domFg = j;
      }
    }
    if (domFg < 0 || domFgTouches < totalPerim * 0.28) continue;
    // Preserve 3-way junctions (e.g. VW metallic silver touching Blue + Charcoal + White)
    if (bgTouches + domFgTouches < totalPerim * 0.80) continue;

    const proj = projectOntoOklabSegment(paletteLabs[c], paletteLabs[domFg], bgLab);
    const strictSegmentAA =
      proj !== null && proj.t > 0.04 && proj.t < 0.96 && proj.perpSq <= 0.006;
    const monotonicChromaticAA =
      !strictSegmentAA &&
      interiorRatio < 0.22 &&
      bgTouches >= totalPerim * 0.30 &&
      domFgTouches >= totalPerim * 0.30 &&
      isWarmCoolMonotonicFringe(paletteLabs[c], paletteLabs[domFg], bgLab);

    // Compression ringing can overshoot the ink instead of blending toward the background.
    // Require a very thin ribbon in contact with both sides and nearly the same ink color.
    const closeInkRinging =
      interiorRatio < 0.15 &&
      bgTouches + domFgTouches >= totalPerim * 0.92 &&
      oklabDistSq(paletteLabs[c], paletteLabs[domFg]) < 0.065 ** 2 &&
      oklabDistSq(paletteLabs[domFg], bgLab) > 0.25 ** 2;
    if (!strictSegmentAA && !monotonicChromaticAA && !closeInkRinging) continue;

    const domRgb = palette[domFg];
    const bgRgb = bgInfo.rgb;
    for (let idx = 0; idx < tail; idx++) {
      const p = queue[idx];
      const pi = p * 4;
      const cov = unmixPairCoverage(rgba[pi], rgba[pi + 1], rgba[pi + 2], domRgb, bgRgb);
      labels[p] = cov < 0.44 ? -1 : domFg;
    }
  }
}

function despeckleLabels(
  labels: Int32Array,
  w: number,
  h: number,
  minArea: number,
  palette: [number, number, number][]
): void {
  const paletteLength = palette.length;
  if (minArea <= 1 || paletteLength === 0) return;

  const paletteLabs = palette.map(([r, g, b]) => rgbToOklab(r, g, b));
  const lowContrastSq = 0.16 * 0.16;
  const maxLowContrastArea = Math.max(minArea * 4, 48);

  const total = w * h;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const bucketSize = paletteLength + 2;
  const neighborCounts = new Int32Array(bucketSize);
  const touchedLabels = new Int32Array(bucketSize);

  for (let start = 0; start < total; start++) {
    const targetLabel = labels[start];
    if (targetLabel < 0 || visited[start]) continue;

    let head = 0;
    let tail = 0;
    let touchedCount = 0;
    visited[start] = 1;
    queue[tail++] = start;

    while (head < tail) {
      const curr = queue[head++];
      const cx = curr % w;
      const cy = (curr - cx) / w;

      for (let dir = 0; dir < 4; dir++) {
        let n = -1;
        if (dir === 0 && cx > 0) n = curr - 1;
        else if (dir === 1 && cx < w - 1) n = curr + 1;
        else if (dir === 2 && cy > 0) n = curr - w;
        else if (dir === 3 && cy < h - 1) n = curr + w;
        if (n < 0) continue;

        const nLabel = labels[n];
        if (nLabel === targetLabel) {
          if (!visited[n]) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        } else {
          const slot = nLabel + 1;
          if (slot >= 0 && slot < bucketSize) {
            if (neighborCounts[slot] === 0) {
              touchedLabels[touchedCount++] = slot;
            }
            neighborCounts[slot]++;
          }
        }
      }
    }

    if (tail < maxLowContrastArea && touchedCount > 0) {
      let bestNeighbor = -1;
      let bestCount = -1;
      for (let i = 0; i < touchedCount; i++) {
        const slot = touchedLabels[i];
        const nLabel = slot - 1;
        const count = neighborCounts[slot];
        const weighted = nLabel >= 0 ? count * 1.15 : count;
        if (weighted > bestCount) {
          bestCount = weighted;
          bestNeighbor = nLabel;
        }
      }

      const isLowContrastPocket =
        bestNeighbor >= 0 &&
        oklabDistSq(paletteLabs[targetLabel], paletteLabs[bestNeighbor]) < lowContrastSq;
      const effectiveMinArea = isLowContrastPocket ? maxLowContrastArea : minArea;

      if (tail < effectiveMinArea && (bestNeighbor >= 0 || tail < Math.min(4, minArea))) {
        for (let k = 0; k < tail; k++) {
          labels[queue[k]] = bestNeighbor;
        }
      }
    }

    for (let i = 0; i < touchedCount; i++) {
      neighborCounts[touchedLabels[i]] = 0;
    }
  }
}

// ---------- Stage 3: Continuous Sub-Pixel Coverage Field + Marching Squares ----------

interface SubpixelLoop {
  sourcePolygon?: TracePoint[];
  points: TracePoint[];
  isHole: boolean;
  isFlatInkCutout?: boolean;
  isFlatInkOutline?: boolean;
  isSolidPanel?: boolean;
}

function signedAreaSubpixel(pts: TracePoint[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

function unmixPairCoverage(
  pr: number,
  pg: number,
  pb: number,
  fg: [number, number, number],
  bg: [number, number, number]
): number {
  const vx = fg[0] - bg[0];
  const vy = fg[1] - bg[1];
  const vz = fg[2] - bg[2];
  const lenSq = vx * vx + vy * vy + vz * vz;
  if (lenSq < 120) return 0.5;
  const t = ((pr - bg[0]) * vx + (pg - bg[1]) * vy + (pb - bg[2]) * vz) / lenSq;
  return Math.max(0, Math.min(1, t));
}

/**
 * Recover cutouts in flat, high-contrast artwork from its original two-color
 * coverage. A swatch useful elsewhere in a collage can be a fringe here.
 */
interface FlatInkArea {
  ink: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  isSolidPanel?: boolean;
}

/** Keep light lettering opaque and fold a same-hue drop shadow into a solid panel. */
function flattenLightLetteredPanel(
  labels: Int32Array, rgba: Uint8ClampedArray, w: number, members: Int32Array, size: number,
  area: FlatInkArea, inkRgb: [number, number, number], paper: [number, number, number],
  palette: [number, number, number][]
): boolean {
  const { ink, left, right, top, bottom } = area;
  const width = right - left, height = bottom - top;
  if (width < height * 2 || size < width * height * 0.64 || Math.min(...paper) < 238) return false;
  const leftAt = new Int32Array(height).fill(right);
  const rightAt = new Int32Array(height).fill(left - 1);
  for (let i = 0; i < size; i++) {
    const p = members[i], x = p % w, row = (p - x) / w - top;
    leftAt[row] = Math.min(leftAt[row], x);
    rightAt[row] = Math.max(rightAt[row], x);
  }
  const topRow = Math.floor(height * 0.1), bottomRow = height - topRow - 1;
  const axis = inkRgb.map((v, i) => v - paper[i]);
  const inkNorm = inkRgb.reduce((sum, v) => sum + v * v, 0);
  const changes: number[] = [];
  const residuals: number[] = [];
  let light = 0, shadow = 0, foreign = 0, total = 0;
  for (let row = topRow; row <= bottomRow; row++) {
    const fraction = (row - topRow) / (bottomRow - topRow);
    const expectedLeft = leftAt[topRow] + fraction * (leftAt[bottomRow] - leftAt[topRow]);
    const expectedRight = rightAt[topRow] + fraction * (rightAt[bottomRow] - rightAt[topRow]);
    if (Math.abs(leftAt[row] - expectedLeft) > 2.1 || Math.abs(rightAt[row] - expectedRight) > 2.1) return false;
    for (let x = leftAt[row] + 3; x <= rightAt[row] - 3; x++) {
      const p = (top + row) * w + x, i = p * 4;
      total++;
      if (rgba[i + 3] < 250) { foreign++; continue; }
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const t = unmixPairCoverage(r, g, b, inkRgb, paper);
      const blendError = (r - paper[0] - t * axis[0]) ** 2 + (g - paper[1] - t * axis[1]) ** 2 +
        (b - paper[2] - t * axis[2]) ** 2;
      if (blendError <= 33 ** 2) {
        if (t < 0.5) light++;
        changes.push(p, t < 0.5 ? -1 : ink);
        continue;
      }
      const shade = (r * inkRgb[0] + g * inkRgb[1] + b * inkRgb[2]) / inkNorm;
      const shadeError = (r - shade * inkRgb[0]) ** 2 + (g - shade * inkRgb[1]) ** 2 + (b - shade * inkRgb[2]) ** 2;
      if (shade >= 0.55 && shade < 0.92 && shadeError <= 40 ** 2) {
        shadow++;
        changes.push(p, ink);
      } else {
        foreign++;
        // These samples are checked only after confirming the two-color panel.
        // A shade just outside the shadow tolerance can still belong to the same ink.
        if (shade >= 0.41 && shade <= 1.1 && shadeError <= 67 ** 2 && t > 0.56) residuals.push(p);
      }
    }
  }
  if (light < total * 0.09 || light > total * 0.34 || shadow < total * 0.012 || foreign > total * 0.035) return false;
  let white = palette.findIndex(rgb => rgb.every(v => v >= 250));
  if (white < 0) {
    if (palette.length >= 64) return false;
    white = palette.length;
    palette.push([255, 255, 255]);
  }
  for (let i = 0; i < changes.length; i += 2) {
    labels[changes[i]] = changes[i + 1] < 0 ? white : ink;
  }
  for (const p of residuals) labels[p] = ink;
  return true;
}

function reconstructFlatInkCutouts(
  labels: Int32Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  palette: [number, number, number][],
  bg: [number, number, number],
  flattenPanels: boolean
): FlatInkArea[] {
  const candidates = palette.map(rgb =>
    Math.max(...rgb) - Math.min(...rgb) >= 42 &&
    rgb.reduce((distance, channel, i) => distance + (channel - bg[i]) ** 2, 0) > 26000);
  if (!candidates.some(Boolean)) return [];
  const areas: FlatInkArea[] = [];
  const visited = new Uint8Array(labels.length);
  const queue = new Int32Array(labels.length);
  for (let start = 0; start < labels.length; start++) {
    const ink = labels[start];
    if (!candidates[ink] || visited[start]) continue;
    visited[start] = 1;
    queue[0] = start;
    let size = 1;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let head = 0; head < size; head++) {
      const p = queue[head], x = p % w, y = (p - x) / w;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let dir = 0; dir < 4; dir++) {
        const q = dir === 0 ? (x > 0 ? p - 1 : -1)
          : dir === 1 ? (x + 1 < w ? p + 1 : -1)
          : dir === 2 ? p - w : p + w;
        if (labels[q] !== ink || visited[q]) continue;
        visited[q] = 1;
        queue[size++] = q;
      }
    }
    const area = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (size < 1000 || size < area * 0.34 || area > 140000) continue;
    // Estimate the ink from this component's solid pixels. A global swatch can
    // average several logos that use slightly different shades of the same blue.
    let red = 0, green = 0, blue = 0, samples = 0;
    for (let i = 0; i < size; i++) {
      const p = queue[i], j = p * 4;
      if (p % w === 0 || p % w === w - 1 ||
        labels[p - 1] !== ink || labels[p + 1] !== ink ||
        labels[p - w] !== ink || labels[p + w] !== ink) continue;
      red += rgba[j]; green += rgba[j + 1]; blue += rgba[j + 2]; samples++;
    }
    if (samples < size * 0.4) continue;
    const localInk: [number, number, number] = [red / samples, green / samples, blue / samples];
    const bounds = { ink, left: x0, top: y0, right: x1 + 1, bottom: y1 + 1 };
    if (flattenPanels && flattenLightLetteredPanel(labels, rgba, w, queue, size, bounds, localInk, bg, palette)) {
      areas.push({ ...bounds, isSolidPanel: true });
      continue;
    }
    const [r, g, b] = localInk;
    let unexplained = 0, foreground = 0, cutout = 0;
    const replacement = new Int32Array(area);
    let index = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++, index++) {
        const p = y * w + x, i = p * 4;
        const t = unmixPairCoverage(rgba[i], rgba[i + 1], rgba[i + 2], localInk, bg);
        const error = (rgba[i] - (bg[0] + t * (r - bg[0]))) ** 2 +
          (rgba[i + 1] - (bg[1] + t * (g - bg[1]))) ** 2 +
          (rgba[i + 2] - (bg[2] + t * (b - bg[2]))) ** 2;
        replacement[index] = labels[p];
        if (rgba[i + 3] < 250 || error > 30 ** 2) {
          unexplained++;
          continue;
        }
        if (t > 0.92) foreground++;
        if (t < 0.08 && x > x0 && x < x1 && y > y0 && y < y1) cutout++;
        replacement[index] = t >= 0.5 ? ink : -1;
      }
    }
    if (unexplained > area * 0.014 || foreground < size * 0.78 || cutout < area * 0.05) continue;
    areas.push(bounds);
    index = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++, index++) labels[y * w + x] = replacement[index];
    }
  }
  return areas;
}

/** Rejoin neutral ink split by quantization and recover weak strokes on light paper. */
function recoverNeutralHairlines(
  labels: Int32Array,
  rgba: Uint8ClampedArray,
  w: number,
  palette: [number, number, number][],
  bg: [number, number, number]
): Uint8Array | null {
  if (Math.min(...bg) < 235 || Math.max(...bg) - Math.min(...bg) > 12) return null;
  const neutral = palette.map(rgb => Math.max(...rgb) - Math.min(...rgb) <= 24);
  const dark = palette.map((rgb, index) => neutral[index] && Math.max(...rgb) <= 115);
  const paper = (bg[0] + bg[1] + bg[2]) / 3;
  const signal = new Uint8Array(labels.length);
  const candidates = new Uint8Array(labels.length);
  for (let p = 0; p < labels.length; p++) {
    const i = p * 4;
    if (rgba[i + 3] < 250) continue;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const contrast = Math.round(paper - (r + g + b) / 3);
    if (contrast < 26 || Math.max(r, g, b) - Math.min(r, g, b) > 18) continue;
    candidates[p] = 1;
    signal[p] = contrast;
  }

  const queue = new Int32Array(labels.length);
  const votes = new Int32Array(palette.length);
  const normals = [1, w, w + 1, w - 1];
  const tangents = [w, 1, w - 1, w + 1];
  for (let seed = 0; seed < labels.length; seed++) {
    if (candidates[seed] !== 1) continue;
    queue[0] = seed;
    candidates[seed] = 0;
    let size = 1;
    let ink = -1;
    let strongest = 0;
    let chromatic = 0;
    votes.fill(0);
    for (let head = 0; head < size; head++) {
      const p = queue[head];
      const label = labels[p];
      if (label >= 0 && !neutral[label]) chromatic++;
      if (label >= 0 && dark[label] && signal[p] >= 125 && ++votes[label] > strongest) {
        strongest = votes[label];
        ink = label;
      }
      const x = p % w;
      const minDx = x > 0 ? -1 : 0;
      const maxDx = x + 1 < w ? 1 : 0;
      for (let dy = -1; dy <= 1; dy++) {
        const row = p + dy * w;
        if (row < 0 || row >= labels.length) continue;
        for (let dx = minDx; dx <= maxDx; dx++) {
          const q = row + dx;
          if (candidates[q] === 1) {
            candidates[q] = 0;
            queue[size++] = q;
          }
        }
      }
    }
    if (ink < 0 || strongest < Math.max(6, size * 0.16) || chromatic > size * 0.06) continue;
    if (size <= 12000 && strongest >= size * 0.30) {
      const color = palette[ink];
      const similar = palette.map((rgb, label) =>
        dark[label] && rgb.every((channel, index) => Math.abs(channel - color[index]) <= 18)
      );
      for (let i = 0; i < size; i++) {
        const p = queue[i];
        const label = labels[p];
        if (label >= 0 && similar[label]) labels[p] = ink;
      }
    }
    if (size > 1400) continue;
    let bridges = 0;
    for (let i = 0; i < size; i++) {
      const p = queue[i];
      const label = labels[p];
      if (label === ink || (label >= 0 && (!neutral[label] || dark[label]))) continue;
      const x = p % w;
      if (x === 0 || x === w - 1 || p < w || p >= labels.length - w) continue;
      const v = signal[p];
      if (v < 36) continue;
      const canBridge = v >= 48 && x >= 5 && x < w - 5 &&
        p >= w * 5 && p < labels.length - w * 5;
      for (let d = 0; d < normals.length; d++) {
        const normal = normals[d], tangent = tangents[d];
        const narrowRidge = signal[p - normal] <= v - 8 && signal[p + normal] <= v - 8 &&
          Math.min(signal[p - tangent], signal[p + tangent]) >= 26;
        let bridge = false;
        if (!narrowRidge && canBridge && d < 2 &&
            signal[p - normal * 2] <= v - 12 && signal[p + normal * 2] <= v - 12) {
          const bank = (step: number): number => {
            for (let distance = 1; distance <= 5; distance++) {
              const sample = p + step * distance;
              if (signal[sample] < 42) break;
              if (labels[sample] === ink && signal[sample] >= 100) return distance;
            }
            return 6;
          };
          bridge = bank(tangent) + bank(-tangent) <= 7;
        }
        if (!narrowRidge && !bridge) continue;
        labels[p] = ink;
        candidates[p] = narrowRidge ? 2 : 3;
        if (!narrowRidge) bridges++;
        break;
      }
    }
    if (bridges < 2) continue;
    const histogram = new Uint16Array(128);
    let solidSamples = 0;
    for (let i = 0; i < size; i++) {
      const p = queue[i];
      const gray = Math.round(paper - signal[p]);
      if (labels[p] === ink && gray >= 0 && gray < histogram.length) {
        histogram[gray]++;
        solidSamples++;
      }
    }
    if (solidSamples < 25) continue;
    let remaining = Math.ceil(solidSamples * 0.24);
    const gray = histogram.findIndex(count => (remaining -= count) <= 0);
    const mean = (rgb: number[]) => (rgb[0] + rgb[1] + rgb[2]) / 3;
    let alternate = ink;
    let difference = Math.abs(mean(palette[ink]) - gray);
    for (let label = 0; label < palette.length; label++) {
      if (!dark[label] || Math.abs(mean(palette[label]) - mean(palette[ink])) > 32) continue;
      const next = Math.abs(mean(palette[label]) - gray);
      if (next >= difference) continue;
      alternate = label;
      difference = next;
    }
    if (alternate === ink) continue;
    for (let i = 0; i < size; i++) {
      const p = queue[i];
      if (labels[p] === ink) labels[p] = alternate;
    }
  }
  return candidates;
}

/**
 * Extracts sub-pixel closed contours for every color layer using Marching Squares (iso = 0.5)
 * on a continuous anti-aliased coverage field.
 *
 * - For single-layer logos/typography on a solid background, uses 7x7 separable FWHM normalization
 *   so both thick calligraphic strokes and 1px hairline text ("M U S I C") trace at their true
 *   sub-pixel 50% edge without staircase artifacts or binary thresholding bumps.
 * - For multi-color artwork, computes symmetric pairwise linear unmixing across color boundaries
 *   so adjacent color regions share identical sub-pixel level sets.
 */
function extractSubpixelLayerContours(
  rgba: Uint8ClampedArray,
  labels: Int32Array,
  w: number,
  h: number,
  palette: [number, number, number][],
  bgInfo: BackgroundInfo | null,
  minArea: number,
  stackRank: Int32Array | null = null,
  preservedHairlines: Uint8Array | null = null
): SubpixelLoop[][] {
  const numColors = palette.length;
  const result: SubpixelLoop[][] = Array.from({ length: numColors }, () => []);
  if (numColors === 0) return result;

  const ws = new MarchingWorkspace(w, h);
  const total = w * h;
  const minLoopArea = Math.max(0.85, Math.min(2.4, minArea * 0.22));

  // Fast path for single-color foreground on detected background (e.g. Aurora Music, line art, monochrome)
  if (numColors === 1 && bgInfo !== null && !bgInfo.hasChromaticLayers) {
    const fg = palette[0];
    const bg = bgInfo.rgb;
    const uRaw = new Float32Array(total);

    for (let p = 0; p < total; p++) {
      const i = p * 4;
      const a = rgba[i + 3] / 255;
      if (a <= 0.02) continue;
      uRaw[p] = a * unmixPairCoverage(rgba[i], rgba[i + 1], rgba[i + 2], fg, bg);
    }

    // Separable 7x7 (radius = 3) local maximum for Full-Width-at-Half-Maximum (FWHM) normalization
    const horizMax = new Float32Array(total);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - 3);
        const x1 = Math.min(w - 1, x + 3);
        let m = 0;
        for (let xx = x0; xx <= x1; xx++) {
          const v = uRaw[row + xx];
          if (v > m) m = v;
        }
        horizMax[row + x] = m;
      }
    }

    const rawPeak = new Float32Array(total);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - 3);
      const y1 = Math.min(h - 1, y + 3);
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let localPeak = 0;
        for (let yy = y0; yy <= y1; yy++) {
          const v = horizMax[yy * w + x];
          if (v > localPeak) localPeak = v;
        }
        rawPeak[row + x] = localPeak;
      }
    }

    ws.beginLayer();
    let minX = w,
      minY = h,
      maxX = -1,
      maxY = -1;

    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - 1);
      const y1 = Math.min(h - 1, y + 1);
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - 1);
        const x1 = Math.min(w - 1, x + 1);
        let sumPeak = 0;
        let cntPeak = 0;
        for (let yy = y0; yy <= y1; yy++) {
          const rOff = yy * w;
          for (let xx = x0; xx <= x1; xx++) {
            sumPeak += rawPeak[rOff + xx];
            cntPeak++;
          }
        }
        const localPeak = sumPeak / cntPeak;
        if (localPeak < 0.28) {
          labels[row + x] = -1;
          continue;
        }
        const cov = Math.min(1, uRaw[row + x] / localPeak);
        ws.set(x, y, cov);
        if (cov >= 0.5) {
          labels[row + x] = 0;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        } else {
          labels[row + x] = -1;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      const loops = traceIsoContours(ws, minX, minY, maxX, maxY, 0.5, minLoopArea);
      result[0] = loops.map((pts) => ({
        points: pts,
        isHole: signedAreaSubpixel(pts) < 0,
      }));
    }
    return result;
  }

  // Multi-layer field construction, restricted to 32×32 tiles where each color (or a hole
  // it closes) actually lives: a collage spreads colors over the whole image, and scanning
  // every color's full bounding box dominated the run time.
  const TILE = 32;
  const tw = Math.ceil(w / TILE);
  const th = Math.ceil(h / TILE);
  const TN = tw * th;
  const colorTiles = new Uint8Array(numColors * TN);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const trow = ((y / TILE) | 0) * tw;
    for (let x = 0; x < w; x++) {
      const l = labels[row + x];
      if (l >= 0 && l < numColors) colorTiles[l * TN + trow + ((x / TILE) | 0)] = 1;
    }
  }
  const filledMark = new Int32Array(total);
  const visitMark = new Int32Array(total);
  const queue = new Int32Array(total);
  const core = new Uint8Array(TN);
  const writeT = new Uint8Array(TN);
  const cellT = new Uint8Array(TN);
  const dilateTiles = (src: Uint8Array, dst: Uint8Array): void => {
    dst.fill(0);
    for (let ty = 0; ty < th; ty++) {
      for (let tx = 0; tx < tw; tx++) {
        if (!src[ty * tw + tx]) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = ty + dy;
          if (yy < 0 || yy >= th) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = tx + dx;
            if (xx >= 0 && xx < tw) dst[yy * tw + xx] = 1;
          }
        }
      }
    }
  };

  /**
   * Stacked layers ("shapes that fit together"): regions of colors painted ABOVE `c` that
   * are completely enclosed by `c` are marked as filled, so the shared edge is traced once
   * (by the upper layer) — no gaps, no slivers, fewer nodes on the lower shape.
   */
  const markCoveredHoles = (c: number, stamp: number, seedTiles: Uint8Array): void => {
    if (!stackRank) return;
    const rc = stackRank[c];
    const isAbove = (l: number) => l >= 0 && l !== c && l < numColors && stackRank[l] > rc;
    for (let t = 0; t < TN; t++) {
      if (!seedTiles[t]) continue;
      const tx = t % tw;
      const ty = (t - tx) / tw;
      const ya = ty * TILE;
      const yb = Math.min(h - 1, ya + TILE - 1);
      const xa = tx * TILE;
      const xb = Math.min(w - 1, xa + TILE - 1);
      for (let y = ya; y <= yb; y++) {
        for (let x = xa; x <= xb; x++) {
          const s0 = y * w + x;
          if (visitMark[s0] === stamp || !isAbove(labels[s0])) continue;
          let head = 0;
          let tail = 0;
          queue[tail++] = s0;
          visitMark[s0] = stamp;
          let enclosed = true;
          while (head < tail) {
            const p = queue[head++];
            const px = p % w;
            const nbs = [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p + w < total ? p + w : -1];
            for (const q of nbs) {
              if (q < 0) {
                enclosed = false;
                continue;
              }
              const ql = labels[q];
              if (ql === c) continue;
              if (!isAbove(ql)) {
                enclosed = false;
                continue;
              }
              if (visitMark[q] !== stamp) {
                visitMark[q] = stamp;
                queue[tail++] = q;
              }
            }
          }
          if (!enclosed) continue;
          for (let k = 0; k < tail; k++) {
            const p = queue[k];
            filledMark[p] = stamp;
            const py = (p / w) | 0;
            core[((py / TILE) | 0) * tw + (((p - py * w) / TILE) | 0)] = 1;
          }
        }
      }
    }
  };

  const localPeakForPureBg = (px: number, py: number, colorIdx: number, fgRgb: [number, number, number], bgRgb: [number, number, number]): number => {
    const px0 = Math.max(0, px - 2);
    const px1 = Math.min(w - 1, px + 2);
    const py0 = Math.max(0, py - 2);
    const py1 = Math.min(h - 1, py + 2);
    let peak = 0;
    for (let yy = py0; yy <= py1; yy++) {
      const rOff = yy * w;
      for (let xx = px0; xx <= px1; xx++) {
        const ql = labels[rOff + xx];
        if (ql !== colorIdx && ql >= 0) continue;
        const qi = (rOff + xx) * 4;
        const qv = (rgba[qi + 3] / 255) * unmixPairCoverage(rgba[qi], rgba[qi + 1], rgba[qi + 2], fgRgb, bgRgb);
        if (qv > peak) peak = qv;
      }
    }
    return peak;
  };

  for (let c = 0; c < numColors; c++) {
    const stamp = c + 1;
    const own = colorTiles.subarray(c * TN, (c + 1) * TN);
    let anyTile = false;
    for (let t = 0; t < TN; t++) if (own[t]) { anyTile = true; break; }
    if (!anyTile) continue;
    core.set(own);
    markCoveredHoles(c, stamp, own);
    dilateTiles(core, writeT);
    dilateTiles(writeT, cellT);

    const fg = palette[c];
    const memberLabel = (q: number, _qx: number, _qy: number): number =>
      labels[q] === c || filledMark[q] === stamp ? c : labels[q];

    for (let t = 0; t < TN; t++) {
    if (!writeT[t]) continue;
    const ttx = t % tw;
    const tty = (t - ttx) / tw;
    const tya = tty * TILE;
    const tyb = Math.min(h - 1, tya + TILE - 1);
    const txa = ttx * TILE;
    const txb = Math.min(w - 1, txa + TILE - 1);
    for (let y = tya; y <= tyb; y++) {
      const row = y * w;
      for (let x = txa; x <= txb; x++) {
        const p = row + x;
        const l = memberLabel(p, x, y);

        const lL = x > 0 ? memberLabel(p - 1, x - 1, y) : -1;
        const lR = x < w - 1 ? memberLabel(p + 1, x + 1, y) : -1;
        const lU = y > 0 ? memberLabel(p - w, x, y - 1) : -1;
        const lD = y < h - 1 ? memberLabel(p + w, x, y + 1) : -1;

        if (l === c) {
          if (lL === c && lR === c && lU === c && lD === c) {
            ws.set(x, y, 1.0);
            continue;
          }
          // Boundary pixel inside layer c: pick dominant contrasting 4-neighbor label
          let other = lL !== c ? lL : lR !== c ? lR : lU !== c ? lU : lD;
          const lCount = (lL !== c ? 1 : 0) + (lR !== c ? 1 : 0) + (lU !== c ? 1 : 0) + (lD !== c ? 1 : 0);
          if (lCount > 1) {
            const cands = [lL, lR, lU, lD];
            let bestFreq = 0;
            for (let k = 0; k < 4; k++) {
              const cand = cands[k];
              if (cand === c) continue;
              let freq = 0;
              for (let m = 0; m < 4; m++) {
                if (cands[m] === cand) freq++;
              }
              if (freq > bestFreq) {
                bestFreq = freq;
                other = cand;
              }
            }
          }
          const i = p * 4;
          let u = 1.0;
          let pureBgBorder = false;
          if (other >= 0) {
            u = unmixPairCoverage(rgba[i], rgba[i + 1], rgba[i + 2], fg, palette[other]);
          } else if (bgInfo !== null) {
            u =
              (rgba[i + 3] / 255) *
              unmixPairCoverage(rgba[i], rgba[i + 1], rgba[i + 2], fg, bgInfo.rgb);
            const hasOtherFg =
              (lL >= 0 && lL !== c) ||
              (lR >= 0 && lR !== c) ||
              (lU >= 0 && lU !== c) ||
              (lD >= 0 && lD !== c);
            const isThinRidge = (lL !== c && lR !== c) || (lU !== c && lD !== c);
            pureBgBorder = !hasOtherFg && !isThinRidge;
            if (!hasOtherFg) {
              const peakU = localPeakForPureBg(x, y, c, fg, bgInfo.rgb);
              if (peakU >= 0.24 && peakU < 0.85) {
                u = Math.min(1.0, u / peakU);
              }
            }
          } else {
            const aL = x > 0 ? rgba[(p - 1) * 4 + 3] : rgba[i + 3];
            const aR = x < w - 1 ? rgba[(p + 1) * 4 + 3] : rgba[i + 3];
            const aU = y > 0 ? rgba[(p - w) * 4 + 3] : rgba[i + 3];
            const aD = y < h - 1 ? rgba[(p + w) * 4 + 3] : rgba[i + 3];
            u = (rgba[i + 3] * 2 + aL + aR + aU + aD) / (6 * 255);
          }
          const recovered = labels[p] === c ? preservedHairlines?.[p] : undefined;
          const minEdge = recovered === 2 ? 0.61 : recovered === 3 ? 0.54 : pureBgBorder ? 0.35 : 0.52;
          ws.set(x, y, Math.max(minEdge, Math.min(1.0, u)));
        } else {
          const touchesC = lL === c || lR === c || lU === c || lD === c;
          if (!touchesC) continue;

          const i = p * 4;
          let u = 0.0;
          let pureBgOuter = false;
          if (l >= 0) {
            u = unmixPairCoverage(rgba[i], rgba[i + 1], rgba[i + 2], fg, palette[l]);
          } else if (bgInfo !== null) {
            u =
              (rgba[i + 3] / 255) *
              unmixPairCoverage(rgba[i], rgba[i + 1], rgba[i + 2], fg, bgInfo.rgb);
            const hasOtherFg =
              (lL >= 0 && lL !== c) ||
              (lR >= 0 && lR !== c) ||
              (lU >= 0 && lU !== c) ||
              (lD >= 0 && lD !== c);
            pureBgOuter = !hasOtherFg;
            if (pureBgOuter) {
              const peakU = localPeakForPureBg(x, y, c, fg, bgInfo.rgb);
              if (peakU >= 0.24 && peakU < 0.85) {
                u = Math.min(1.0, u / peakU);
              }
            }
          } else {
            const aL = x > 0 ? rgba[(p - 1) * 4 + 3] : rgba[i + 3];
            const aR = x < w - 1 ? rgba[(p + 1) * 4 + 3] : rgba[i + 3];
            const aU = y > 0 ? rgba[(p - w) * 4 + 3] : rgba[i + 3];
            const aD = y < h - 1 ? rgba[(p + w) * 4 + 3] : rgba[i + 3];
            u = (rgba[i + 3] * 2 + aL + aR + aU + aD) / (6 * 255);
          }
          const maxOuter = pureBgOuter ? 0.49 : 0.48;
          ws.set(x, y, Math.max(0.0, Math.min(maxOuter, u)));
        }
      }
    }
    }

    const loops = traceIsoContours(ws, 0, 0, w - 1, h - 1, 0.5, minLoopArea, {
      mask: cellT,
      size: TILE,
      tw,
      th,
    });
    // Clear only what was written, ready for the next color
    for (let t = 0; t < TN; t++) {
      if (!writeT[t]) continue;
      const ttx = t % tw;
      const tty = (t - ttx) / tw;
      for (let y = tty * TILE; y <= Math.min(h - 1, tty * TILE + TILE - 1); y++) {
        for (let x = ttx * TILE; x <= Math.min(w - 1, ttx * TILE + TILE - 1); x++) ws.set(x, y, 0);
      }
    }
    result[c] = loops.map((pts) => ({
      points: pts,
      isHole: signedAreaSubpixel(pts) < 0,
    }));
  }

  return result;
}

// ---------- Stage 4: Algebraic Circle Detection & Command Formatting ----------

interface CircleFit {
  cx: number;
  cy: number;
  r: number;
  rmsErr: number;
  maxErr: number;
}

function fitCircleAlgebraic(pts: TracePoint[]): CircleFit | null {
  const n = pts.length;

  let meanX = 0;
  let meanY = 0;
  for (const p of pts) {
    meanX += p.x;
    meanY += p.y;
  }
  meanX /= n;
  meanY /= n;

  let sumX = 0,
    sumY = 0,
    sumX2 = 0,
    sumY2 = 0,
    sumXY = 0,
    sumZ = 0,
    sumXZ = 0,
    sumYZ = 0;

  for (const p of pts) {
    const x = p.x - meanX;
    const y = p.y - meanY;
    const z = x * x + y * y;
    sumX += x;
    sumY += y;
    sumX2 += x * x;
    sumY2 += y * y;
    sumXY += x * y;
    sumZ += z;
    sumXZ += x * z;
    sumYZ += y * z;
  }

  const m00 = sumX2,
    m01 = sumXY,
    m02 = sumX;
  const m10 = sumXY,
    m11 = sumY2,
    m12 = sumY;
  const m20 = sumX,
    m21 = sumY,
    m22 = n;

  const det =
    m00 * (m11 * m22 - m12 * m21) -
    m01 * (m10 * m22 - m12 * m20) +
    m02 * (m10 * m21 - m11 * m20);

  if (Math.abs(det) < 1e-6) return null;

  const b0 = -sumXZ;
  const b1 = -sumYZ;
  const b2 = -sumZ;

  const A =
    (b0 * (m11 * m22 - m12 * m21) -
      m01 * (b1 * m22 - m12 * b2) +
      m02 * (b1 * m21 - m11 * b2)) /
    det;
  const B =
    (m00 * (b1 * m22 - m12 * b2) -
      b0 * (m10 * m22 - m12 * m20) +
      m02 * (m10 * b2 - b1 * m20)) /
    det;
  const C =
    (m00 * (m11 * b2 - b1 * m21) -
      m01 * (m10 * b2 - b1 * m20) +
      b0 * (m10 * m21 - m11 * m20)) /
    det;

  const dx = -A / 2;
  const dy = -B / 2;
  const rSq = dx * dx + dy * dy - C;
  if (rSq <= 0) return null;

  const r = Math.sqrt(rSq);
  const cx = dx + meanX;
  const cy = dy + meanY;

  let sumErrSq = 0;
  let maxErr = 0;
  for (const p of pts) {
    const err = Math.abs(Math.hypot(p.x - cx, p.y - cy) - r);
    sumErrSq += err * err;
    if (err > maxErr) maxErr = err;
  }

  return { cx, cy, r, rmsErr: Math.sqrt(sumErrSq / n), maxErr };
}

/**
 * Validates whether a closed sub-pixel contour is a genuine circle (and NOT a squircle,
 * rounded rectangle, or typographic oval) using aspect ratio, quadrant coverage, and
 * sub-pixel radial RMS/peak bounds.
 */
function tryFitRealCircle(pts: TracePoint[], noiseScale = 1, pattern?: 'local' | 'dense'): CircleFit | null {
  if (pts.length < (pattern === 'dense' ? 6 : pattern === 'local' ? 8 : 12)) return null;

  const fit = fitCircleAlgebraic(pts);
  if (!fit) return null;

  const { cx, cy, r, rmsErr, maxErr } = fit;
  // Keep the prior size floor for independent fits. A group can supply
  // additional evidence for circles whose outlines have only a few samples.
  if (r <= (pattern === 'dense' ? 1.15 : Math.sqrt(20)) || (pattern === 'local' && r >= 5) ||
      (pattern === 'dense' && r > 12 * noiseScale)) return null;

  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  let qMask = 0;

  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;

    const px = p.x - cx;
    const py = p.y - cy;
    if (px >= 0 && py >= 0) qMask |= 1;
    else if (px < 0 && py >= 0) qMask |= 2;
    else if (px < 0 && py < 0) qMask |= 4;
    else qMask |= 8;
  }
  if (qMask !== 15) return null;

  const wSpan = maxX - minX;
  const hSpan = maxY - minY;
  if (pattern === 'dense') {
    return Math.abs(wSpan - hSpan) <= Math.max(0.92 * noiseScale, r * 0.24) &&
      rmsErr <= Math.min(0.8 * noiseScale, r * 0.21) &&
      maxErr <= Math.min(1.75 * noiseScale, r * 0.38) ? fit : null;
  }
  if (Math.abs(wSpan - hSpan) > Math.max(0.85 * noiseScale, r * 0.065)) return null;

  const rs = r / noiseScale;
  if (pattern === 'local') {
    return Math.abs(wSpan - hSpan) <= r * 0.28 &&
      rmsErr <= Math.min(0.42, r * 0.14) &&
      maxErr <= Math.min(0.78, r * 0.26) ? fit : null;
  }
  if (r < 5) {
    // Small dots have fewer samples. Prefer a circle only when the entire
    // contour agrees, so rounded squares and tiny lettering retain their shape.
    return Math.abs(wSpan - hSpan) <= r * 0.17 &&
      rmsErr <= Math.min(0.26, r * 0.065) &&
      maxErr <= Math.min(0.52, r * 0.13) ? fit : null;
  }
  const maxAllowedRms = noiseScale * Math.min(0.48, Math.max(0.24, 0.18 + rs * 0.0022));
  const maxAllowedPeak = noiseScale * Math.min(1.15, Math.max(0.58, 0.44 + rs * 0.0045));

  if (rmsErr <= maxAllowedRms && maxErr <= maxAllowedPeak) {
    return fit;
  }

  return null;
}

function sameDotInk(a: [number, number, number], b: [number, number, number]): boolean {
  if (a.every((channel, i) => Math.abs(channel - b[i]) <= 52)) return true;
  if (a.some((channel, i) => Math.abs(channel - b[i]) > 96)) return false;
  // A global palette can label the faint edge of a dot as a lighter swatch.
  // Compare directions away from white so that those swatches can support each other.
  const aR = 255 - a[0], aG = 255 - a[1], aB = 255 - a[2];
  const bR = 255 - b[0], bG = 255 - b[1], bB = 255 - b[2];
  return aR * bR + aG * bG + aB * bB >= 0.985 * Math.hypot(aR, aG, aB) * Math.hypot(bR, bG, bB);
}

function hasCirclePattern(
  dot: CircleFit, color: [number, number, number],
  seeds: Array<{ fit: CircleFit; color: [number, number, number] }>,
  noiseScale: number, dense: boolean
): boolean {
  const maxDistance = dense ? Math.max(42 * noiseScale, dot.r * 7) : 26;
  let neighbors = 0;
  let sectors = 0;
  for (const seed of seeds) {
    const dx = seed.fit.cx - dot.cx, dy = seed.fit.cy - dot.cy;
    const distance = Math.hypot(dx, dy);
    if (distance < dot.r + seed.fit.r || distance > maxDistance) continue;
    if (dense) {
      if (seed.fit.r < dot.r * 0.38 || seed.fit.r > dot.r * 3.1 || !sameDotInk(seed.color, color)) continue;
    } else if (seed.color.some((channel, index) => Math.abs(channel - color[index]) > 34)) continue;
    neighbors++;
    if (!dense && neighbors >= 3) return true;
    const sector = Math.floor((Math.atan2(dy, dx) + Math.PI) * (4 / Math.PI)) % 8;
    sectors |= 1 << sector;
  }
  // Require support from three different directions, not a row of periods or
  // neighboring punctuation. Section sizes may vary within an emblem.
  const remaining = sectors & (sectors - 1);
  return dense && neighbors >= 5 && (remaining & (remaining - 1)) !== 0;
}

function fmt(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(2).replace(/\.?0+$/, '');
}

function commandsToSvgPath(cmds: VectorCommand[]): string {
  let d = '';
  for (const cmd of cmds) {
    if (cmd.type === 'M') {
      d += `M${fmt(cmd.x)} ${fmt(cmd.y)}`;
    } else if (cmd.type === 'L') {
      d += `L${fmt(cmd.x)} ${fmt(cmd.y)}`;
    } else if (cmd.type === 'C') {
      d += `C${fmt(cmd.x1)} ${fmt(cmd.y1)},${fmt(cmd.x2)} ${fmt(cmd.y2)},${fmt(cmd.x)} ${fmt(cmd.y)}`;
    } else {
      d += 'Z';
    }
  }
  return d;
}

function buildCircleCommands(
  cx: number,
  cy: number,
  r: number,
  isHole: boolean
): { commands: VectorCommand[]; nodes: VectorNodePoint[] } {
  const k = 0.552284749831 * r;
  const dir = isHole ? -1 : 1;

  const commands: VectorCommand[] = [
    { type: 'M', x: cx + r, y: cy },
    {
      type: 'C',
      x1: cx + r,
      y1: cy + dir * k,
      x2: cx + k,
      y2: cy + dir * r,
      x: cx,
      y: cy + dir * r,
    },
    {
      type: 'C',
      x1: cx - k,
      y1: cy + dir * r,
      x2: cx - r,
      y2: cy + dir * k,
      x: cx - r,
      y: cy,
    },
    {
      type: 'C',
      x1: cx - r,
      y1: cy - dir * k,
      x2: cx - k,
      y2: cy - dir * r,
      x: cx,
      y: cy - dir * r,
    },
    {
      type: 'C',
      x1: cx + k,
      y1: cy - dir * r,
      x2: cx + r,
      y2: cy - dir * k,
      x: cx + r,
      y: cy,
    },
    { type: 'Z' },
  ];

  const nodes: VectorNodePoint[] = [
    { x: cx + r, y: cy, isCorner: false, isCircleNode: true },
    { x: cx, y: cy + dir * r, isCorner: false, isCircleNode: true },
    { x: cx - r, y: cy, isCorner: false, isCircleNode: true },
    { x: cx, y: cy - dir * r, isCorner: false, isCircleNode: true },
  ];

  return { commands, nodes };
}

// ---------- SVG & React Document Builders ----------

export function buildSvgDocument(
  width: number,
  height: number,
  layers: VectorLayer[],
  antiGap: boolean
): string {
  const visibleLayers = layers.filter((l) => l.visible && l.pathData.length > 0);
  const applyAntiGap = antiGap && visibleLayers.length > 1;

  const pathElements = visibleLayers
    .map((layer) => {
      const strokeW = Math.max(width, height) >= 900 ? '0.24' : '0.36';
      const strokeAttr = applyAntiGap
        ? ` stroke="${layer.hex}" stroke-width="${strokeW}" stroke-linejoin="round"`
        : '';
      return `  <path id="${layer.id}" fill="${layer.hex}" fill-rule="evenodd"${strokeAttr} d="${layer.pathData}"/>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Imagen vectorizada con Zythos">\n${pathElements}\n</svg>`;
}

export function buildReactComponentCode(
  width: number,
  height: number,
  layers: VectorLayer[],
  antiGap: boolean
): string {
  const visibleLayers = layers.filter((l) => l.visible && l.pathData.length > 0);
  const applyAntiGap = antiGap && visibleLayers.length > 1;

  const pathElements = visibleLayers
    .map((layer) => {
      const strokeW = Math.max(width, height) >= 900 ? 0.24 : 0.36;
      const strokeAttr = applyAntiGap
        ? ` stroke="${layer.hex}" strokeWidth={${strokeW}} strokeLinejoin="round"`
        : '';
      return `      <path\n        id="${layer.id}"\n        fill="${layer.hex}"\n        fillRule="evenodd"${strokeAttr}\n        d="${layer.pathData}"\n      />`;
    })
    .join('\n');

  return `import type { SVGProps } from 'react';

export function VectorArtwork(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 ${width} ${height}"
      width="${width}"
      height="${height}"
      {...props}
    >
${pathElements}
    </svg>
  );
}
`;
}

// ---------- Stage 1–3 Memoization & Main Vectorization Entrypoint ----------

interface PreparedCircleCandidate {
  layerIdx: number;
  cx: number;
  cy: number;
  r: number;
  isHole: boolean;
}

interface QuantizedStageCache {
  compactNeutralMark: boolean;
  compactMarkEnabled: boolean;
  presetId: VectorizerParams['presetId'];
  sourceCanvas: AnyCanvas;
  sourceRevision: number;
  origW: number;
  origH: number;
  aiUpscaledCanvas: AnyCanvas | null;
  colorCount: number;
  minArea: number;
  preBlur: number;
  removeBg: boolean;
  monochromeMode: boolean;
  procW: number;
  procH: number;
  scaleX: number;
  scaleY: number;
  uniformScale: number;
  palette: [number, number, number][];
  pixelCounts: Int32Array;
  totalOpaquePixels: number;
  layerOrder: number[];
  rawLoopsByColor: SubpixelLoop[][];
  sharedBoundaries: boolean;
  neutralMetalTones: boolean;
  coverageRefinement: boolean;
  coverageRefined: boolean;
  sharedContours: Map<number, VectorCommand[][]>;
  sharedRegionCount: number;
  /** Processing px per source px of real detail: tolerances scale with it (HD restored at 2×). */
  traceNoiseScale: number;
}

let cachedQuantizedStage: QuantizedStageCache | null = null;

/** Release large working buffers when another engine is selected. */
export function releaseQuantizedStage(): void {
  cachedQuantizedStage = null;
}

/**
 * Builds the label map for a restored low-res input: keeps the restoration's exact labels,
 * drops pixels removed as background/transparent, and compacts unused palette entries.
 */
function labelsFromRestoration(
  restoredLabels: Int32Array,
  restoredPalette: [number, number, number][],
  transparentMask: Uint8Array,
  bgInfo: BackgroundInfo | null,
  preserveInteriorFills = false
): QuantizedResult {
  const total = restoredLabels.length;
  const labels = new Int32Array(total);
  const used = new Int32Array(restoredPalette.length);
  // Palette entries matching the removed background become transparent (enclosed counters too)
  const isBg = restoredPalette.map(
    ([r, g, b]) => !preserveInteriorFills && bgInfo !== null && oklabDistSq(rgbToOklab(r, g, b), bgInfo.lab) <= 0.03 * 0.03
  );
  for (let i = 0; i < total; i++) {
    const raw = restoredLabels[i];
    const l = transparentMask[i] || raw < 0 || isBg[raw] ? -1 : raw;
    labels[i] = l;
    if (l >= 0) used[l]++;
  }
  const remap = new Int32Array(restoredPalette.length).fill(-1);
  const palette: [number, number, number][] = [];
  for (let c = 0; c < restoredPalette.length; c++) {
    if (used[c] > 0) {
      remap[c] = palette.length;
      palette.push(restoredPalette[c]);
    }
  }
  for (let i = 0; i < total; i++) if (labels[i] >= 0) labels[i] = remap[labels[i]];
  return { labels, palette };
}

function canReuseQuantizedStage(
  cache: QuantizedStageCache | null,
  sourceCanvas: AnyCanvas,
  sourceRevision: number,
  origW: number,
  origH: number,
  params: VectorizerParams,
  aiUpscaledCanvas: AnyCanvas | null
): cache is QuantizedStageCache {
  return (
    cache !== null &&
    cache.presetId === params.presetId &&
    cache.sourceCanvas === sourceCanvas &&
    cache.sourceRevision === sourceRevision &&
    cache.origW === origW &&
    cache.origH === origH &&
    cache.aiUpscaledCanvas === aiUpscaledCanvas &&
    cache.colorCount === params.colorCount &&
    cache.compactMarkEnabled === (params.curveSmoothing >= 60 && params.pathPrecision <= 8 && params.simplifyContours !== false) &&
    cache.minArea === params.minArea &&
    cache.preBlur === params.preBlur &&
    cache.removeBg === params.removeBg &&
    cache.sharedBoundaries === (params.sharedBoundaries !== false && params.curveSmoothing > 0) &&
    cache.neutralMetalTones === (params.neutralMetalTones !== false && params.colorCount === 0) &&
    cache.coverageRefinement === (params.coverageRefinement === true) &&
    cache.monochromeMode === params.monochromeMode
  );
}

export function vectorizeSourceCanvas(
  sourceCanvas: AnyCanvas,
  params: VectorizerParams,
  sourceRevision = 0,
  aiUpscaledCanvas: AnyCanvas | null = null,
  onProgress?: (event: ProcessingProgress) => void
): VectorizationResult {
  const t0 = performance.now();

  const origW = sourceCanvas.width;
  const origH = sourceCanvas.height;

  let stage: QuantizedStageCache;

  if (
    canReuseQuantizedStage(
      cachedQuantizedStage,
      sourceCanvas,
      sourceRevision,
      origW,
      origH,
      params,
      aiUpscaledCanvas
    )
  ) {
    stage = cachedQuantizedStage;
  } else {
    let procW: number;
    let procH: number;
    let upsampledByBicubic = false;

    // Rebuild a clean flat-color version first (super-resolved for small inputs): pure
    // palette + edge-blend unmixing, so the tracer never sees AA fringes or JPEG noise.
    onProgress?.({phase:'palette'});
    const refined = !aiUpscaledCanvas && params.coverageRefinement === true && params.preBlur === 0
      ? refineSmallNeutralMark(sourceCanvas) : null;
    const compactMarkEnabled = params.curveSmoothing >= 60 && params.pathPrecision <= 8 && params.simplifyContours !== false;
    const compactNeutralMark = params.presetId === 'logo' && params.colorCount === 0 &&
      params.preBlur === 0 && compactMarkEnabled && !aiUpscaledCanvas && isCompactNeutralMark(sourceCanvas);
    const restored =
      !aiUpscaledCanvas && canRestoreArtwork(origW, origH) && !(origW === 512 && origH === 512)
        ? restoreLowResArtwork(refined ?? sourceCanvas, {
            maxColors: params.colorCount,
            monochrome: params.monochromeMode,
          })
        : null;
    const hiResCanvas = aiUpscaledCanvas ?? restored?.canvas ?? null;

    if (restored) {
      procW = restored.canvas.width;
      procH = restored.canvas.height;
    } else if (hiResCanvas) {
      const aiMax = Math.max(hiResCanvas.width, hiResCanvas.height);
      const aiFit = Math.min(1, 1760 / Math.max(1, aiMax));
      procW = Math.max(16, Math.round(hiResCanvas.width * aiFit));
      procH = Math.max(16, Math.round(hiResCanvas.height * aiFit));
    } else {
      const maxOrigDim = Math.max(origW, origH);
      const scale =
        origW === 512 && origH === 512
          ? 1
          : maxOrigDim < 1200
            ? Math.min(2.6, Math.max(1.5, 1560 / Math.max(1, maxOrigDim)))
            : Math.min(1, 1760 / maxOrigDim);
      procW = Math.max(16, Math.round(origW * scale));
      procH = Math.max(16, Math.round(origH * scale));
      upsampledByBicubic = scale > 1.15;
    }

    const procCanvas = createCanvas(procW, procH);
    const pctx = get2d(procCanvas, true);
    if (!pctx) {
      throw new Error('No se pudo inicializar el contexto 2D de procesamiento.');
    }

    pctx.imageSmoothingEnabled = true;
    pctx.imageSmoothingQuality = 'high';
    pctx.drawImage(hiResCanvas ?? sourceCanvas, 0, 0, procW, procH);
    const imgData = pctx.getImageData(0, 0, procW, procH);

    // Stage 1: Edge-Preserving Smooth (+ JPEG/neural deblocking & halo-free sharpen on upscaled low-res inputs)
    // Restored inputs are already noise-free flat color, so they skip the extra smoothing.
    const smoothIters =
      (aiUpscaledCanvas || upsampledByBicubic) && params.preBlur === 0 ? 1 : params.preBlur;
    const smoothed = applyEdgePreservingSmooth(imgData.data, procW, procH, smoothIters);
    if (!hiResCanvas && upsampledByBicubic) {
      applyClampedEdgeSharpen(smoothed, procW, procH, 0.62);
    }

    const effectiveMinArea = aiUpscaledCanvas
      ? Math.max(params.minArea, Math.round(params.minArea * 1.25))
      : restored
        ? Math.max(params.minArea, Math.round(params.minArea * restored.scale *
            (compactNeutralMark ? restored.scale * 0.35 : 0.75)))
        : params.minArea;

    const totalPixels = procW * procH;
    const transparentMask = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      if (smoothed[i * 4 + 3] < 128) transparentMask[i] = 1;
    }

    let bgInfo: BackgroundInfo | null = null;
    if (params.removeBg) {
      onProgress?.({phase:'background'});
      bgInfo = detectAndRemoveBackground(smoothed, procW, procH, transparentMask, params.presetId === 'illustration');
    }

    // Stage 2: OKLab Quantization + Edge De-Aliasing + Sandwiched Ribbon Pruning + Despeckle
    // Restored low-res inputs already carry their exact palette and clean labels.
    const usesRestoredLabels =
      restored !== null && restored.canvas.width === procW && restored.canvas.height === procH;
    onProgress?.({phase:'palette'});
    const { labels, palette } = usesRestoredLabels
      ? labelsFromRestoration(restored.labels, restored.palette, transparentMask, bgInfo,
          params.presetId === 'illustration' && bgInfo?.hasChromaticLayers === true)
      : quantizeColors(smoothed, procW, procH, transparentMask, params, bgInfo);
    // A palette swatch can be a real color in one logo and an edge blend in another.
    // Resolve those cases locally and recover coverage from the original working samples.
    const edgePixels = (usesRestoredLabels && params.preBlur === 0 ? restored.sourcePixels : null) ?? smoothed;
    if (!usesRestoredLabels || (edgePixels !== smoothed && bgInfo !== null)) {
      deAliasLabelBoundaries(labels, edgePixels, palette, procW, procH, bgInfo);
      pruneThinSandwichedComponents(labels, edgePixels, procW, procH, effectiveMinArea, palette, bgInfo);
    }
    despeckleLabels(labels, procW, procH, effectiveMinArea, palette);
    if (compactNeutralMark) {
      const panel = bgInfo ? -1 : palette.findIndex(rgb => rgb.every((channel,i) => Math.abs(channel-smoothed[i])<=8));
      if(bgInfo || panel>=0)cleanCompactMarkLabels(labels,procW,procH,palette.length,procW/origW,panel);
    }
    // Automatic monochrome logo palettes can contain two nearby blacks from
    // compression ringing. Treat them as one ink on a detected white background.
    if (params.presetId === 'logo' && params.colorCount === 0 && bgInfo &&
        Math.min(...bgInfo.rgb) >= 245 && palette.length === 2 &&
        palette.every(rgb => Math.max(...rgb) <= 75 && Math.max(...rgb) - Math.min(...rgb) <= 8) &&
        palette[0].every((channel, i) => Math.abs(channel - palette[1][i]) <= 26)) {
      let balance = 0;
      for (const label of labels) balance += label === 0 ? 1 : label === 1 ? -1 : 0;
      palette.splice(0, 2, palette[balance < 0 ? 1 : 0]);
      for (let i = 0; i < labels.length; i++) if (labels[i] >= 0) labels[i] = 0;
    }
    const flatInkAreas = bgInfo?.hasChromaticLayers && edgePixels !== smoothed && !params.monochromeMode
      ? reconstructFlatInkCutouts(labels, edgePixels, procW, procH, palette, bgInfo.rgb, params.colorCount === 0)
      : [];
    const preservedHairlines = bgInfo?.hasChromaticLayers && edgePixels !== smoothed
      ? recoverNeutralHairlines(labels, edgePixels, procW, palette, bgInfo.rgb)
      : null;


    // Stage 3: Continuous Sub-Pixel Coverage Field + Marching Squares (iso = 0.5)
    // Paint order: largest regions at the bottom. Known before tracing so lower layers
    // can close the holes that upper layers will cover.
    const preCounts = new Int32Array(palette.length);
    for (let i = 0; i < totalPixels; i++) if (labels[i] >= 0) preCounts[labels[i]]++;
    const stackRank = new Int32Array(palette.length);
    palette
      .map((_, idx) => idx)
      .sort((a, b) => preCounts[b] - preCounts[a])
      .forEach((idx, rank) => (stackRank[idx] = rank));

    onProgress?.({phase:'contours'});
    const rawLoopsByColor = extractSubpixelLayerContours(
      edgePixels,
      labels,
      procW,
      procH,
      palette,
      bgInfo,
      effectiveMinArea,
      stackRank,
      preservedHairlines
    );
    if(compactNeutralMark){
      const patches=refineCompactPalette(labels,procW,procH,palette,sourceCanvas,procW/origW,rawLoopsByColor);
      for(const patch of patches){
        while(rawLoopsByColor.length<palette.length)rawLoopsByColor.push([]);
        rawLoopsByColor[patch.color].push({points:patch.points,isHole:false,sourcePolygon:patch.sourcePolygon});
      }
      harmonizeCompactRepeats(rawLoopsByColor,palette,procW/origW);
    }
    for (const { ink, left, top, right, bottom, isSolidPanel } of flatInkAreas) {
      for (const loop of rawLoopsByColor[ink]) {
        if (isSolidPanel) {
          if (!loop.isHole && loop.points.every(p =>
            p.x >= left - 1.5 && p.x <= right + 1.5 && p.y >= top - 1.5 && p.y <= bottom + 1.5) &&
            Math.abs(signedAreaSubpixel(loop.points)) > (right - left) * (bottom - top) * 0.7) {
            loop.isSolidPanel = true;
          }
          continue;
        }
        if (loop.isHole && loop.points.every(p => p.x > left && p.x < right && p.y > top && p.y < bottom)) {
          loop.isFlatInkCutout = true;
        }
        if (!loop.isHole && loop.points.length <= 720 && loop.points.every(p =>
          p.x >= left - 1 && p.x <= right + 1 && p.y >= top - 1 && p.y <= bottom + 1)) {
          loop.isFlatInkOutline = true;
        }
      }
    }
    const sharedBoundaries = params.sharedBoundaries !== false && params.curveSmoothing > 0;
    const neutralMetalTones = params.neutralMetalTones !== false && params.colorCount === 0;
    const patches = sharedBoundaries && bgInfo && edgePixels !== smoothed && !params.monochromeMode
      ? traceSharedNeutralRegions(labels, edgePixels, procW, procH, palette, bgInfo.rgb, neutralMetalTones)
      : [];
    const sharedContours = new Map<number, VectorCommand[][]>();
    for (const { bounds: [x0, y0, x1, y1], contours, originalColors } of patches) {
      for (const color of originalColors) {
        rawLoopsByColor[color] = rawLoopsByColor[color].filter(loop =>
          !loop.points.every(p => p.x >= x0 - 1 && p.x <= x1 + 2 && p.y >= y0 - 1 && p.y <= y1 + 2));
      }
      for (const [color, paths] of contours) {
        const existing = sharedContours.get(color);
        if (existing) for (const path of paths) existing.push(path);
        else sharedContours.set(color, paths.slice());
      }
    }

    const pixelCounts = new Int32Array(palette.length);
    let totalOpaquePixels = 0;
    for (let i = 0; i < totalPixels; i++) {
      const l = labels[i];
      if (l >= 0 && l < palette.length) {
        pixelCounts[l]++;
        totalOpaquePixels++;
      }
    }

    const layerOrder = palette
      .map((_, idx) => idx)
      .filter((idx) => pixelCounts[idx] > 0 || (rawLoopsByColor[idx]?.length ?? 0) > 0)
      .sort((a, b) => pixelCounts[b] - pixelCounts[a]);

    const scaleX = origW / procW;
    const scaleY = origH / procH;
    // HD inputs restored at 2× carry their pixel-level noise at 2× too: widen fitting
    // tolerances accordingly (low-res inputs are already smoothed by the B-spline).
    const traceNoiseScale =
      restored && Math.max(origW, origH) > LOW_RES_RESTORE_MAX_DIM
        ? Math.max(1, restored.scale)
        : 1;

    stage = {
      presetId: params.presetId,
      sourceCanvas,
      sourceRevision,
      origW,
      origH,
      aiUpscaledCanvas,
      colorCount: params.colorCount,
      minArea: params.minArea,
      preBlur: params.preBlur,
      removeBg: params.removeBg,
      monochromeMode: params.monochromeMode,
      coverageRefinement: params.coverageRefinement === true,
      coverageRefined: refined !== null && restored !== null,
      compactNeutralMark,
      compactMarkEnabled,
      procW,
      procH,
      scaleX,
      scaleY,
      uniformScale: (scaleX + scaleY) / 2,
      palette,
      pixelCounts,
      totalOpaquePixels,
      layerOrder,
      rawLoopsByColor,
      sharedBoundaries,
      neutralMetalTones,
      sharedContours,
      sharedRegionCount: patches.length,
      traceNoiseScale,
    };
    cachedQuantizedStage = stage;
  }

  const {
    procW,
    procH,
    scaleX,
    scaleY,
    uniformScale,
    palette,
    pixelCounts,
    totalOpaquePixels,
    layerOrder,
    rawLoopsByColor,
    sharedContours,
    sharedRegionCount,
    traceNoiseScale,
  } = stage;

  const tPrec = (params.pathPrecision - 1) / 9;
  const bezierTolerance = (1.25 - tPrec * 0.92) * traceNoiseScale; // ~0.43 at precision 9, ~0.53 at precision 8
  const lineTolerance = Math.max(0.28, Math.min(0.64, (bezierTolerance / traceNoiseScale) * 0.9)) * traceNoiseScale;
  const baseSmoothPasses = Math.round((params.curveSmoothing / 100) * 2);
  const cornerNoiseScale = Math.max(1, Math.max(procW, procH) / STANDARD_WORK_DIM);
  const protectGlyphSpacing = params.simplifyContours !== false && params.presetId === 'logo' &&
    params.curveSmoothing >= 60 && params.pathPrecision <= 8;

  // Stage 4: Detect algebraic real circles & prepare sub-pixel loops
  interface LoopEntry {
    sourcePolygon?: TracePoint[];
    points: TracePoint[];
    isHole: boolean;
    circleFit: CircleFit | null;
    shapeFit: FittedShape | null;
    isFlatInkCutout?: boolean;
    isFlatInkOutline?: boolean;
    isSolidPanel?: boolean;
    leftGuard?: number;
    rightGuard?: number;
  }

  const perColorLoops: Array<{ colorIdx: number; items: LoopEntry[] }> = [];
  let ellipsesCount = 0;
  let roundRectsCount = 0;
  let ellipticArcsCount = 0;
  const allCircleCandidates: PreparedCircleCandidate[] = [];
  const strictCircles = new Map<TracePoint[], CircleFit>();
  const dotSeeds: Array<{ fit: CircleFit; color: [number, number, number] }> = [];
  const patternCircles = new Map<TracePoint[], CircleFit>();
  const patternScale = Math.max(traceNoiseScale, Math.min(3, procW / origW / 2));
  if (params.curveSmoothing > 0) {
    for (const colorIdx of layerOrder) {
      const color = palette[colorIdx];
      for (const loop of rawLoopsByColor[colorIdx] ?? []) {
        const fit = tryFitRealCircle(loop.points, traceNoiseScale);
        if (!fit) continue;
        strictCircles.set(loop.points, fit);
        if (!loop.isHole && fit.r <= 9 * patternScale) dotSeeds.push({ fit, color });
      }
    }
  }

  if (dotSeeds.length >= 5 && params.simplifyContours !== false) {
    const pending: Array<{ points: TracePoint[]; fit: CircleFit; color: [number, number, number] }> = [];
    const confirmed = [...dotSeeds];
    for (const colorIdx of layerOrder) {
      const color = palette[colorIdx];
      for (const loop of rawLoopsByColor[colorIdx] ?? []) {
        if (loop.isHole || loop.points.length > 84 * patternScale || strictCircles.has(loop.points)) continue;
        const fit = tryFitRealCircle(loop.points, patternScale, 'dense');
        if (!fit) continue;
        if (hasCirclePattern(fit, color, dotSeeds, patternScale, true)) {
          patternCircles.set(loop.points, fit);
          confirmed.push({ fit, color });
        } else {
          pending.push({ points: loop.points, fit, color });
        }
      }
    }
    // Use a fixed second pass so accepted dots can corroborate nearby smaller
    // dots without a chain of weak matches growing out of the cluster.
    if (confirmed.length > dotSeeds.length) {
      for (const { points, fit, color } of pending) {
        if (hasCirclePattern(fit, color, confirmed, patternScale, true)) patternCircles.set(points, fit);
      }
    }
  }

  for (const colorIdx of layerOrder) {
    const rawLoops = rawLoopsByColor[colorIdx] ?? [];
    const items: LoopEntry[] = [];

    for (const rawLoop of rawLoops) {
      let circleFit = strictCircles.get(rawLoop.points) ?? patternCircles.get(rawLoop.points) ?? null;
      if (!circleFit && !rawLoop.isHole && dotSeeds.length >= 3 && rawLoop.points.length <= 44) {
        const color = palette[colorIdx];
        const local = tryFitRealCircle(rawLoop.points, traceNoiseScale, 'local');
        if (local && hasCirclePattern(local, color, dotSeeds, traceNoiseScale, false)) circleFit = local;
      }

      if (circleFit) {
        allCircleCandidates.push({
          layerIdx: perColorLoops.length,
          cx: circleFit.cx * scaleX,
          cy: circleFit.cy * scaleY,
          r: circleFit.r * uniformScale,
          isHole: rawLoop.isHole,
        });
      }

      // Whole shapes: exact ellipses and (rounded) rectangles when the contour truly is one
      const shapeFit =
        !circleFit && params.curveSmoothing > 0
          ? (tryFitEllipse(rawLoop.points, traceNoiseScale) ??
            (stage.compactNeutralMark ? tryFitEllipse(rawLoop.points, procW / origW * 1.2) : null) ??
            tryFitRoundedRect(rawLoop.points, traceNoiseScale))
          : null;
      if (shapeFit) {
        if (shapeFit.kind === 'ellipse') ellipsesCount++;
        else roundRectsCount++;
      }

      items.push({
        points: rawLoop.points,
        sourcePolygon: rawLoop.sourcePolygon,
        isHole: rawLoop.isHole,
        circleFit,
        shapeFit,
        isFlatInkCutout: rawLoop.isFlatInkCutout,
        isFlatInkOutline: rawLoop.isFlatInkOutline,
        isSolidPanel: rawLoop.isSolidPanel,
      });
    }

    if (protectGlyphSpacing && Math.max(...palette[colorIdx]) <= 115 &&
        Math.max(...palette[colorIdx]) - Math.min(...palette[colorIdx]) <= 22) {
      const bounds = items.flatMap(item => {
        if (item.isHole || item.circleFit || item.shapeFit || item.points.length < 30) return [];
        let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
        for (const { x, y } of item.points) {
          left = Math.min(left, x); right = Math.max(right, x);
          top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
        return right - left >= 9 && bottom - top >= 14 ? [{ item, left, right, top, bottom }] : [];
      }).sort((a, b) => a.left - b.left);
      for (let i = 0; i < bounds.length; i++) {
        const a = bounds[i];
        for (let j = i + 1; j < bounds.length && bounds[j].left - a.right <= 4; j++) {
          const b = bounds[j];
          const gap = b.left - a.right;
          const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (gap < 0.35 || overlap < 0.70 * Math.max(a.bottom - a.top, b.bottom - b.top)) continue;
          // Corner extrapolation must leave the gap visible in the source contour.
          a.item.rightGuard = a.right;
          b.item.leftGuard = b.left;
        }
      }
    }

    if (items.length > 0 || sharedContours.has(colorIdx)) {
      perColorLoops.push({ colorIdx, items });
    }
  }

  // Align nearly concentric circle centers so concentric rings share exact coordinates
  const circleGroupVisited = new Uint8Array(allCircleCandidates.length);
  for (let i = 0; i < allCircleCandidates.length; i++) {
    if (circleGroupVisited[i]) continue;
    circleGroupVisited[i] = 1;
    const group = [allCircleCandidates[i]];

    for (let j = i + 1; j < allCircleCandidates.length; j++) {
      if (circleGroupVisited[j]) continue;
      const dist = Math.hypot(
        allCircleCandidates[j].cx - allCircleCandidates[i].cx,
        allCircleCandidates[j].cy - allCircleCandidates[i].cy
      );
      if (dist <= 3.0) {
        circleGroupVisited[j] = 1;
        group.push(allCircleCandidates[j]);
      }
    }

    if (group.length > 1) {
      let sumX = 0;
      let sumY = 0;
      for (const item of group) {
        sumX += item.cx;
        sumY += item.cy;
      }
      let meanCx = sumX / group.length;
      let meanCy = sumY / group.length;

      if (Math.abs(meanCx - origW / 2) <= 1.4) meanCx = origW / 2;
      if (Math.abs(meanCy - origH / 2) <= 1.4) meanCy = origH / 2;

      for (const item of group) {
        item.cx = meanCx;
        item.cy = meanCy;
      }
    }
  }

  onProgress?.({phase:'fitting'});
  // Stage 5: Fit Schneider least-squares cubic Beziers + exact straight lines
  const layers: VectorLayer[] = [];
  const allNodes: VectorNodePoint[] = [];
  const wireframePaths: string[] = [];

  let totalPaths = 0;
  let totalNodes = 0;
  let circlesCount = 0;
  let linesCount = 0;
  let cornersCount = 0;
  let curvesCount = 0;
  let circleCursor = 0;

  for (const entry of perColorLoops) {
    const layerId = `zythos-layer-${layers.length + 1}`;
    const layerCommands: VectorCommand[] = [];
    const layerNonCircleCommands: VectorCommand[] = [];
    const layerCircles: DetectedCircle[] = [];
    const layerPathParts: string[] = [];
    let layerNodeCount = 0;
    let layerSubpaths = 0;

    for (const path of sharedContours.get(entry.colorIdx) ?? []) {
      const commands = path.map((cmd): VectorCommand => {
        if (cmd.type === 'Z') return cmd;
        const x = cmd.x * scaleX;
        const y = cmd.y * scaleY;
        if (cmd.type !== 'M') {
          layerNodeCount++;
          allNodes.push({ x, y, isCorner: false });
        }
        if (cmd.type === 'L') linesCount++;
        if (cmd.type === 'C') {
          curvesCount++;
          return { type: 'C', x, y, x1: cmd.x1 * scaleX, y1: cmd.y1 * scaleY,
            x2: cmd.x2 * scaleX, y2: cmd.y2 * scaleY };
        }
        return { type: cmd.type, x, y };
      });
      for (const command of commands) {
        layerCommands.push(command);
        layerNonCircleCommands.push(command);
      }
      layerPathParts.push(commandsToSvgPath(commands));
      layerSubpaths++;
    }

    for (const item of entry.items) {
      if (item.circleFit) {
        const aligned = allCircleCandidates[circleCursor++];
        const { commands, nodes } = buildCircleCommands(
          aligned.cx,
          aligned.cy,
          aligned.r,
          aligned.isHole
        );
        layerCommands.push(...commands);
        layerPathParts.push(commandsToSvgPath(commands));
        layerCircles.push({
          cx: aligned.cx,
          cy: aligned.cy,
          r: aligned.r,
          isHole: aligned.isHole,
          layerId,
        });
        allNodes.push(...nodes);
        layerNodeCount += nodes.length;
        layerSubpaths++;
        circlesCount++;
        curvesCount += 4;
      } else if (item.shapeFit) {
        const shaped = shapeCommands(item.shapeFit, scaleX, scaleY, item.isHole);
        const cmds = shaped.commands as VectorCommand[];
        layerCommands.push(...cmds);
        layerNonCircleCommands.push(...cmds);
        layerPathParts.push(commandsToSvgPath(cmds));
        for (const n of shaped.nodes) allNodes.push({ x: n.x, y: n.y, isCorner: true });
        layerNodeCount += shaped.nodes.length;
        layerSubpaths++;
        linesCount += shaped.lines;
        curvesCount += shaped.curves;
        cornersCount += item.shapeFit.kind === 'roundrect' && item.shapeFit.r === 0 ? 4 : 0;
      } else {
        const loopPasses =
          item.points.length < 180 ? Math.min(1, baseSmoothPasses) : baseSmoothPasses;
        const polygon = params.curveSmoothing <= 0 ? null
          : (item.sourcePolygon ? exactCompactPolygon(item.sourcePolygon) : null) ??
          (stage.compactNeutralMark ? fitCompactPolygon(item.points,procW/origW) : null) ?? (
          item.isSolidPanel ? fitStraightPanel(item.points)
          : item.isFlatInkCutout && params.pathPrecision <= 8 ? fitStraightCutout(item.points)
          : !item.isHole && params.simplifyContours !== false && params.pathPrecision <= 8
            ? fitStraightCutout(item.points, true)
          : null);
        const simplify = params.simplifyContours !== false && params.curveSmoothing >= 60 &&
          procW * procH >= 1_000_000 && params.pathPrecision <= 8;
        const cleanLetterEdges = params.simplifyContours !== false && params.presetId === 'logo' &&
          params.curveSmoothing >= 60 && params.pathPrecision <= 8 &&
          (stage.coverageRefined || stage.compactNeutralMark || Math.min(origW, origH) >= 200);
        const letterFitScale = stage.compactNeutralMark
          ? Math.max(1, procW / origW * 0.28)
          : cleanLetterEdges && !stage.coverageRefined
            ? Math.max(1, Math.min(1.8, procW / origW * 0.9)) : 1;
        const traced = polygon ??
          (stage.compactNeutralMark && item.isHole ? fitCompactDShape(item.points, procW / origW) : null) ??
          (stage.compactNeutralMark && !item.isHole && Math.max(...palette[entry.colorIdx]) < 60
            ? fitCompactOpenBowl(item.points, procW / origW) : null) ??
          (stage.compactNeutralMark ? fitCompactCurves(item.points, procW / origW) : null) ?? fitTracedLoop(item.points, {
          tolerance: bezierTolerance * letterFitScale,
          lineTolerance: stage.compactNeutralMark ? Math.min(lineTolerance * letterFitScale,procW/origW*0.18)
            : lineTolerance * letterFitScale,
          cornerAngleDeg: params.cornerAngle,
          smoothPasses: loopPasses,
          polygonMode: params.curveSmoothing <= 0,
          cornerNoiseScale: params.curveSmoothing > 0 ? Math.max(cornerNoiseScale, letterFitScale) : 1,
          preserveRoundedShoulders: item.isFlatInkOutline,
          regularizeStraightEdges: cleanLetterEdges,
        });
        if (!traced || traced.segments.length === 0) continue;
        const arch = simplify && !polygon && !item.isHole
          ? fitCappedArch(item.points, traced, Math.max(0.85, bezierTolerance))
          : null;
        // Partial elliptic arcs: stretches following the contour's dominant ellipse (an
        // oval whose edge a letter touches) become exact arcs; the rest stays as traced.
        const compact = cleanLetterEdges && !polygon
          ? simplifyFittedSegments(traced, item.points,
              stage.compactNeutralMark ? procW / origW * 0.18 : stage.coverageRefined ? 0.42 : 0.32, true)
          : traced;
        const arced =
          params.curveSmoothing > 0 && !arch && !polygon ? applyEllipticArcs(compact, item.points, traceNoiseScale) : null;
        const fitted = arch ?? arced?.loop ?? (simplify && !polygon && !cleanLetterEdges
          ? simplifyFittedSegments(traced, item.points, 0.26) : compact);
        if (arced) ellipticArcsCount += arced.arcs;

        const fitX = (x: number) => Math.max(item.leftGuard ?? -Infinity,
          Math.min(item.rightGuard ?? Infinity, x)) * scaleX;
        const cmds: VectorCommand[] = [
          {
            type: 'M',
            x: fitX(fitted.startX),
            y: fitted.startY * scaleY,
          },
        ];

        for (let s = 0; s < fitted.segments.length; s++) {
          const seg = fitted.segments[s];
          if (seg.type === 'L') {
            cmds.push({
              type: 'L',
              x: fitX(seg.x),
              y: seg.y * scaleY,
            });
          } else {
            cmds.push({
              type: 'C',
              x1: fitX(seg.x1),
              y1: seg.y1 * scaleY,
              x2: fitX(seg.x2),
              y2: seg.y2 * scaleY,
              x: fitX(seg.x),
              y: seg.y * scaleY,
            });
          }

          allNodes.push({
            x: fitX(seg.x),
            y: seg.y * scaleY,
            isCorner: fitted.segments[(s + 1) % fitted.segments.length].startsAtCorner,
          });
        }
        cmds.push({ type: 'Z' });

        layerCommands.push(...cmds);
        layerNonCircleCommands.push(...cmds);
        layerPathParts.push(commandsToSvgPath(cmds));
        layerNodeCount += fitted.segments.length;
        layerSubpaths++;
        linesCount += fitted.linesCount;
        cornersCount += fitted.cornersCount;
        curvesCount += fitted.curvesCount;
      }
    }

    if (layerPathParts.length === 0) continue;

    const pathData = layerPathParts.join(' ');
    wireframePaths.push(pathData);
    onProgress?.({phase:'fitting',vectorPreview:{width:origW,height:origH,path:pathData}});
    const [r, g, b] = palette[entry.colorIdx];
    const hex = rgbToHex(r, g, b);

    totalPaths += layerSubpaths;
    totalNodes += layerNodeCount;

    layers.push({
      id: layerId,
      index: layers.length,
      hex,
      originalHex: hex,
      rgb: [Math.round(r), Math.round(g), Math.round(b)],
      pathData,
      commands: layerCommands,
      nonCircleCommands: layerNonCircleCommands,
      circles: layerCircles,
      pathCount: layerSubpaths,
      nodeCount: layerNodeCount,
      pixelCount: pixelCounts[entry.colorIdx],
      areaPercentage:
        totalOpaquePixels > 0 ? (pixelCounts[entry.colorIdx] / totalOpaquePixels) * 100 : 0,
      visible: true,
    });
  }

  const svgString = buildSvgDocument(origW, origH, layers, params.antiGap);
  const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
  const svgBytes = new Blob([svgString]).size;

  return {
    svgString,
    layers,
    stats: {
      width: origW,
      height: origH,
      processWidth: procW,
      processHeight: procH,
      totalPaths,
      totalNodes,
      colorCount: layers.length,
      elapsedMs,
      svgBytes,
      circlesCount,
      ellipsesCount,
      roundRectsCount,
      ellipticArcsCount,
      linesCount,
      cornersCount,
      curvesCount,
      sharedRegionCount,
      coverageRefined: stage.coverageRefined,
    },
    nodes: allNodes,
    wireframePaths,
  };
}
