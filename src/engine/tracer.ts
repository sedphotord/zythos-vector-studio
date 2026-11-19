/**
 * Sub-pixel faithful tracer:
 *  1. Marching-squares iso-contours (iso = 0.5) over per-layer anti-aliasing coverage fields,
 *     so outlines follow the true edge of the source artwork instead of the pixel staircase.
 *  2. Bevel-skipping multi-scale corner detection + tangent-ray intersection corner restoration,
 *     recovering crisp geometric corners on typography ("A", "U", "R", "M", "I") that were
 *     chamfered by raster anti-aliasing.
 *  3. Corner-anchored straight-stem decomposition (splitting straight H/V stems from tangent
 *     curved bowls on letters like "U", "R", "D", "P", "B") + Schneider least-squares cubic
 *     Bezier fitting.
 */

export interface TracePoint {
  x: number;
  y: number;
}

// ---------- Marching Squares ----------

export class MarchingWorkspace {
  readonly W: number;
  readonly H: number;
  readonly V: number;
  readonly pf: Float32Array;
  readonly nbA: Int32Array;
  readonly nbB: Int32Array;
  readonly visited: Uint8Array;
  readonly touched: Int32Array;

  constructor(w: number, h: number) {
    this.W = w + 2;
    this.H = h + 2;
    this.V = this.W * this.H;
    this.pf = new Float32Array(this.V);
    this.nbA = new Int32Array(this.V * 2).fill(-1);
    this.nbB = new Int32Array(this.V * 2).fill(-1);
    this.visited = new Uint8Array(this.V * 2);
    this.touched = new Int32Array(this.V * 2);
  }

  /** Clears the padded scalar field before writing a new layer. */
  beginLayer(): void {
    this.pf.fill(0);
  }

  /** Writes the coverage value of pixel (x, y). */
  set(x: number, y: number, value: number): void {
    this.pf[(y + 1) * this.W + (x + 1)] = value;
  }
}

/** Tile mask restricting work to blocks of `size`×`size` pixels (cells use the same grid). */
export interface ActiveTiles {
  mask: Uint8Array;
  size: number;
  tw: number;
  th: number;
}

function polygonArea(pts: TracePoint[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/**
 * Extracts closed iso-contours of the field currently stored in the workspace,
 * scanning only the pixel bounding box [x0..x1] x [y0..y1].
 * Returned coordinates are continuous pixel-space (pixel centers at +0.5).
 */
export function traceIsoContours(
  ws: MarchingWorkspace,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  iso: number,
  minLoopArea: number,
  tiles?: ActiveTiles
): TracePoint[][] {
  const { W, H, V, pf, nbA, nbB, visited, touched } = ws;
  let tc = 0;

  const link = (a: number, b: number): void => {
    if (nbA[a] < 0) {
      nbA[a] = b;
      touched[tc++] = a;
    } else {
      nbB[a] = b;
    }
    if (nbA[b] < 0) {
      nbA[b] = a;
      touched[tc++] = b;
    } else {
      nbB[b] = a;
    }
  };

  const cx0 = Math.max(0, x0);
  const cx1 = Math.min(W - 2, x1 + 1);
  const cy0 = Math.max(0, y0);
  const cy1 = Math.min(H - 2, y1 + 1);

  const doCell = (cx: number, cy: number): void => {
      const i = cy * W + cx;
      const vtl = pf[i];
      const vtr = pf[i + 1];
      const vbl = pf[i + W];
      const vbr = pf[i + W + 1];

      let c = 0;
      if (vtl >= iso) c |= 8;
      if (vtr >= iso) c |= 4;
      if (vbr >= iso) c |= 2;
      if (vbl >= iso) c |= 1;
      if (c === 0 || c === 15) return;

      const top = i;
      const bottom = i + W;
      const left = V + i;
      const right = V + i + 1;

      switch (c) {
        case 1:
        case 14:
          link(left, bottom);
          break;
        case 2:
        case 13:
          link(bottom, right);
          break;
        case 3:
        case 12:
          link(left, right);
          break;
        case 4:
        case 11:
          link(top, right);
          break;
        case 6:
        case 9:
          link(top, bottom);
          break;
        case 7:
        case 8:
          link(left, top);
          break;
        case 5: {
          const center = (vtl + vtr + vbl + vbr) * 0.25;
          if (center >= iso) {
            link(left, top);
            link(bottom, right);
          } else {
            link(left, bottom);
            link(top, right);
          }
          break;
        }
        case 10: {
          const center = (vtl + vtr + vbl + vbr) * 0.25;
          if (center >= iso) {
            link(top, right);
            link(left, bottom);
          } else {
            link(left, top);
            link(bottom, right);
          }
          break;
        }
        default:
          break;
      }
  };

  if (tiles) {
    // Only cells of active tiles (the field is zero everywhere else)
    const { mask, size, tw, th } = tiles;
    for (let ty = 0; ty < th; ty++) {
      const ya = Math.max(cy0, ty * size);
      const yb = Math.min(cy1, ty === th - 1 ? cy1 : ty * size + size - 1);
      for (let tx = 0; tx < tw; tx++) {
        if (!mask[ty * tw + tx]) continue;
        const xa = Math.max(cx0, tx * size);
        const xb = Math.min(cx1, tx === tw - 1 ? cx1 : tx * size + size - 1);
        for (let cy = ya; cy <= yb; cy++) for (let cx = xa; cx <= xb; cx++) doCell(cx, cy);
      }
    }
  } else {
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) doCell(cx, cy);
  }

  const pointOf = (id: number): TracePoint => {
    if (id < V) {
      const gy = (id / W) | 0;
      const gx = id - gy * W;
      const f0 = pf[id];
      const f1 = pf[id + 1];
      const d = f1 - f0;
      const t = Math.abs(d) < 1e-9 ? 0.5 : Math.min(1, Math.max(0, (iso - f0) / d));
      return { x: gx + t - 0.5, y: gy - 0.5 };
    }
    const j = id - V;
    const gy = (j / W) | 0;
    const gx = j - gy * W;
    const f0 = pf[j];
    const f1 = pf[j + W];
    const d = f1 - f0;
    const t = Math.abs(d) < 1e-9 ? 0.5 : Math.min(1, Math.max(0, (iso - f0) / d));
    return { x: gx - 0.5, y: gy + t - 0.5 };
  };

  const loops: TracePoint[][] = [];

  for (let k = 0; k < tc; k++) {
    const start = touched[k];
    if (visited[start]) continue;

    const raw: TracePoint[] = [];
    let prev = -1;
    let cur = start;
    while (true) {
      visited[cur] = 1;
      raw.push(pointOf(cur));
      const a = nbA[cur];
      const b = nbB[cur];
      const nxt = prev === -1 ? a : a !== prev ? a : b;
      if (nxt < 0 || visited[nxt]) break;
      prev = cur;
      cur = nxt;
    }

    const pts: TracePoint[] = [];
    for (const p of raw) {
      const last = pts[pts.length - 1];
      if (!last || Math.abs(last.x - p.x) + Math.abs(last.y - p.y) > 0.04) {
        pts.push(p);
      }
    }
    if (pts.length > 2) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.abs(last.x - first.x) + Math.abs(last.y - first.y) <= 0.04) pts.pop();
    }

    if (pts.length >= 3 && Math.abs(polygonArea(pts)) >= minLoopArea) {
      loops.push(pts);
    }
  }

  for (let k = 0; k < tc; k++) {
    const id = touched[k];
    nbA[id] = -1;
    nbB[id] = -1;
    visited[id] = 0;
  }

  return loops;
}

// ---------- Arc-length & Corner Geometry Helpers ----------

function buildCumulative(pts: TracePoint[]): Float64Array {
  const n = pts.length;
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    cum[i + 1] = cum[i] + Math.hypot(b.x - a.x, b.y - a.y);
  }
  return cum;
}

function pointAtArc(pts: TracePoint[], cum: Float64Array, s: number): TracePoint {
  const n = pts.length;
  const per = cum[n];
  if (per < 1e-9) return { x: pts[0].x, y: pts[0].y };
  let u = s % per;
  if (u < 0) u += per;

  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= u) lo = mid;
    else hi = mid - 1;
  }
  const seg = cum[lo + 1] - cum[lo];
  const f = seg > 1e-9 ? (u - cum[lo]) / seg : 0;
  const a = pts[lo];
  const b = pts[(lo + 1) % n];
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

function armStraightnessDeg(
  pts: TracePoint[],
  cum: Float64Array,
  sNear: number,
  sFar: number
): number {
  const sMid = 0.5 * (sNear + sFar);
  const p0 = pointAtArc(pts, cum, sNear);
  const pm = pointAtArc(pts, cum, sMid);
  const p1 = pointAtArc(pts, cum, sFar);
  const v1x = pm.x - p0.x;
  const v1y = pm.y - p0.y;
  const v2x = p1.x - pm.x;
  const v2y = p1.y - pm.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-6 || l2 < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function turnMetricsAt(
  pts: TracePoint[],
  cum: Float64Array,
  i: number,
  dFine: number,
  d1: number,
  d0: number,
  d2: number
): {
  fineDeg: number;
  localDeg: number;
  armDeg: number;
  shortArmDeg: number;
  minArmBendDeg: number;
  maxArmBendDeg: number;
  maxShortBendDeg: number;
  sameSign: boolean;
} {
  const s = cum[i];
  const b = pts[i];

  const af = pointAtArc(pts, cum, s - dFine);
  const cf = pointAtArc(pts, cum, s + dFine);
  const vf1x = b.x - af.x;
  const vf1y = b.y - af.y;
  const vf2x = cf.x - b.x;
  const vf2y = cf.y - b.y;
  const lf1 = Math.hypot(vf1x, vf1y);
  const lf2 = Math.hypot(vf2x, vf2y);
  const fineDeg =
    lf1 > 1e-6 && lf2 > 1e-6
      ? (Math.acos(Math.max(-1, Math.min(1, (vf1x * vf2x + vf1y * vf2y) / (lf1 * lf2)))) * 180) / Math.PI
      : 0;

  const a = pointAtArc(pts, cum, s - d1);
  const c = pointAtArc(pts, cum, s + d1);

  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-6 || l2 < 1e-6) {
    return {
      fineDeg: 0,
      localDeg: 0,
      armDeg: 0,
      shortArmDeg: 0,
      minArmBendDeg: 180,
      maxArmBendDeg: 180,
      maxShortBendDeg: 180,
      sameSign: false,
    };
  }

  const cosLocal = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  const localDeg = (Math.acos(cosLocal) * 180) / Math.PI;
  const crossLocal = v1x * v2y - v1y * v2x;

  // Short-cap arm window [0.38, 1.48] that stays strictly inside ~1.8-2.2px stroke caps
  const d0s = 0.38;
  const d2s = 1.48;
  const psIn0 = pointAtArc(pts, cum, s - d2s);
  const psIn1 = pointAtArc(pts, cum, s - d0s);
  const psOut0 = pointAtArc(pts, cum, s + d0s);
  const psOut1 = pointAtArc(pts, cum, s + d2s);
  const sInX = psIn1.x - psIn0.x;
  const sInY = psIn1.y - psIn0.y;
  const sOutX = psOut1.x - psOut0.x;
  const sOutY = psOut1.y - psOut0.y;
  const lsIn = Math.hypot(sInX, sInY);
  const lsOut = Math.hypot(sOutX, sOutY);
  const shortArmDeg =
    lsIn > 1e-6 && lsOut > 1e-6
      ? (Math.acos(Math.max(-1, Math.min(1, (sInX * sOutX + sInY * sOutY) / (lsIn * lsOut)))) * 180) / Math.PI
      : localDeg;
  const shortBendIn = armStraightnessDeg(pts, cum, s - d2s, s - d0s);
  const shortBendOut = armStraightnessDeg(pts, cum, s + d0s, s + d2s);
  const maxShortBendDeg = Math.max(shortBendIn, shortBendOut);

  // Bevel-skipping arms outside the +-d0 raster anti-aliasing rounding zone
  const pIn0 = pointAtArc(pts, cum, s - d2);
  const pIn1 = pointAtArc(pts, cum, s - d0);
  const pOut0 = pointAtArc(pts, cum, s + d0);
  const pOut1 = pointAtArc(pts, cum, s + d2);

  const rawInX = pIn1.x - pIn0.x;
  const rawInY = pIn1.y - pIn0.y;
  const rawOutX = pOut1.x - pOut0.x;
  const rawOutY = pOut1.y - pOut0.y;
  const rawBendIn = armStraightnessDeg(pts, cum, s - d2, s - d0);
  const rawBendOut = armStraightnessDeg(pts, cum, s + d0, s + d2);

  // If a long arm [d0, d2] wrapped around the opposite corner of a ~2px cap while
  // the short arm [0.38, 1.48] is straight, use the unwrapped short arm for that side
  const useShortIn = shortBendIn <= 14.0 && rawBendIn > shortBendIn + 7.5 && lsIn > 1e-6;
  const useShortOut = shortBendOut <= 14.0 && rawBendOut > shortBendOut + 7.5 && lsOut > 1e-6;

  const inX = useShortIn ? sInX : rawInX;
  const inY = useShortIn ? sInY : rawInY;
  const outX = useShortOut ? sOutX : rawOutX;
  const outY = useShortOut ? sOutY : rawOutY;
  const bendIn = useShortIn ? shortBendIn : rawBendIn;
  const bendOut = useShortOut ? shortBendOut : rawBendOut;

  const lIn = Math.hypot(inX, inY);
  const lOut = Math.hypot(outX, outY);
  if (lIn < 1e-6 || lOut < 1e-6) {
    return {
      fineDeg,
      localDeg,
      armDeg: localDeg,
      shortArmDeg,
      minArmBendDeg: 0,
      maxArmBendDeg: 0,
      maxShortBendDeg,
      sameSign: true,
    };
  }

  const cosArm = Math.max(-1, Math.min(1, (inX * outX + inY * outY) / (lIn * lOut)));
  const armDeg = (Math.acos(cosArm) * 180) / Math.PI;
  const crossArm = inX * outY - inY * outX;

  return {
    fineDeg,
    localDeg,
    armDeg,
    shortArmDeg,
    minArmBendDeg: Math.min(bendIn, bendOut),
    maxArmBendDeg: Math.max(bendIn, bendOut),
    maxShortBendDeg,
    sameSign: crossLocal * crossArm >= 0,
  };
}

function normalize(x: number, y: number): TracePoint {
  const l = Math.hypot(x, y);
  return l > 1e-9 ? { x: x / l, y: l > 1e-9 ? y / l : 0 } : { x: 1, y: 0 };
}

function isThinStrokeLoop(pts: TracePoint[], per: number): boolean {
  if (pts.length < 3 || per < 1e-6) return false;
  const absArea = Math.abs(polygonArea(pts));
  const strokeWidth = (2 * absArea) / per;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const bboxMax = Math.max(maxX - minX, maxY - minY);
  return strokeWidth <= 3.6 || bboxMax <= 30;
}

/**
 * Bevel-skipping scale-ratio corner detector:
 * Adapts sampling scales to the stroke thickness (2*Area/Perimeter) so small typography
 * ("M U S I C", stroke width ~2.1px) resolves both corners of every narrow stroke terminal
 * without merging them or suppressing the second corner via minSep.
 */
function detectCorners(pts: TracePoint[], cum: Float64Array, thresholdDeg: number, noiseScale: number): number[] {
  const n = pts.length;
  const per = cum[n];
  if (n < 6 || per < 7) return [];

  const thinStroke = isThinStrokeLoop(pts, per);
  const scale = thinStroke || per < 60 ? 1 : noiseScale;
  const dFine = (thinStroke ? 0.56 : 0.68) * scale;
  const d1 = (thinStroke ? 0.94 : per < 26 ? 1.05 : 1.35) * scale;
  const d0 = (thinStroke ? 0.4 : Math.min(0.65, per * 0.025)) * scale;
  const d2 = Math.min(3.2 * scale, Math.max(1.85, per / 5.5));

  const minLocal = Math.max(thinStroke ? 27 : 31, thresholdDeg * (thinStroke ? 0.6 : 0.66));
  const minArm = Math.max(thinStroke ? 39 : 42, thresholdDeg * 0.84);

  const cands: Array<{ i: number; score: number }> = [];

  for (let i = 0; i < n; i++) {
    const {
      fineDeg,
      localDeg,
      armDeg,
      shortArmDeg,
      minArmBendDeg,
      maxArmBendDeg,
      maxShortBendDeg,
      sameSign,
    } = turnMetricsAt(pts, cum, i, dFine, d1, d0, d2);
    if (!sameSign) continue;

    // 1. Corner between two straight arms (e.g. "A", "M", "U", "R", "I")
    const isStraightArmCorner =
      minArmBendDeg <= 10.5 &&
      maxArmBendDeg <= 16.5 &&
      localDeg >= 23 &&
      armDeg >= Math.max(38, thresholdDeg * 0.78);

    // 2. Corner of a narrow (~2px) stroke cap meeting a stem or terminal (e.g. small "U", "M", "I", "S", "C")
    const isShortCapCorner =
      minArmBendDeg <= 11.5 &&
      maxShortBendDeg <= 14.0 &&
      shortArmDeg >= 50 &&
      localDeg >= 23 &&
      fineDeg >= 17.5;

    // 3. General corner (if one arm is a tight curve like the loop of "S" or "C",
    //    require localized fine-scale corner sharpness so smooth curved bellies are not split)
    const hasCurvedArm = maxArmBendDeg > 16.5;
    const isStandardCorner =
      localDeg >= minLocal &&
      armDeg >= minArm &&
      localDeg >= 0.54 * Math.min(armDeg, 92) &&
      (!hasCurvedArm || (fineDeg >= (thinStroke ? 22.0 : 25.5) && fineDeg >= 0.56 * localDeg));

    if (!isStraightArmCorner && !isShortCapCorner && !isStandardCorner) continue;

    // On larger non-thin shapes, reject 1-2px raster/WebP staircase wobbles whose wider chord doesn't turn
    if (!thinStroke && per >= 60) {
      const dWide = Math.min(3.8, Math.max(2.4, per * 0.025)) * scale;
      const pW0 = pointAtArc(pts, cum, cum[i] - dWide);
      const pW1 = pointAtArc(pts, cum, cum[i] + dWide);
      const vw1x = pts[i].x - pW0.x;
      const vw1y = pts[i].y - pW0.y;
      const vw2x = pW1.x - pts[i].x;
      const vw2y = pW1.y - pts[i].y;
      const lw1 = Math.hypot(vw1x, vw1y);
      const lw2 = Math.hypot(vw2x, vw2y);
      if (lw1 > 1e-6 && lw2 > 1e-6) {
        const wideDeg =
          (Math.acos(Math.max(-1, Math.min(1, (vw1x * vw2x + vw1y * vw2y) / (lw1 * lw2)))) * 180) /
          Math.PI;
        const prominence = perpDistance(pts[i], pW0, pW1);
        if (wideDeg < Math.max(21, thresholdDeg * 0.44) && prominence < 0.58) {
          continue;
        }
      }
    }

    cands.push({
      i,
      score: fineDeg * 0.45 + localDeg * 0.65 + 0.35 * Math.min(Math.max(armDeg, shortArmDeg), 115),
    });
  }

  cands.sort((p, q) => q.score - p.score);
  const minSep = thinStroke ? 0.86 : per < 32 ? 1.15 : 1.45;
  const accepted: number[] = [];
  for (const c of cands) {
    let ok = true;
    for (const j of accepted) {
      const dd = Math.abs(cum[c.i] - cum[j]);
      if (Math.min(dd, per - dd) < minSep) {
        ok = false;
        break;
      }
    }
    if (ok) accepted.push(c.i);
  }
  accepted.sort((p, q) => p - q);
  return accepted;
}

function smoothOpenCurveSpan(pts: TracePoint[], passes: number): TracePoint[] {
  const n = pts.length;
  if (n < 5 || passes <= 0) return pts.map((p) => ({ x: p.x, y: p.y }));

  let curr = pts.map((p) => ({ x: p.x, y: p.y }));
  let next = pts.map((p) => ({ x: p.x, y: p.y }));

  const step = (src: TracePoint[], dst: TracePoint[], factor: number): void => {
    dst[0].x = src[0].x;
    dst[0].y = src[0].y;
    dst[n - 1].x = src[n - 1].x;
    dst[n - 1].y = src[n - 1].y;
    for (let i = 1; i < n - 1; i++) {
      const p = src[i - 1];
      const c = src[i];
      const q = src[i + 1];
      dst[i].x = c.x + factor * (0.5 * (p.x + q.x) - c.x);
      dst[i].y = c.y + factor * (0.5 * (p.y + q.y) - c.y);
    }
  };

  for (let k = 0; k < passes; k++) {
    step(curr, next, 0.45);
    step(next, curr, -0.47);
  }
  return curr;
}

function taubinClosed(pts: TracePoint[], passes: number): TracePoint[] {
  const n = pts.length;
  if (n < 5 || passes <= 0) return pts.map((p) => ({ x: p.x, y: p.y }));
  let curr = pts.map((p) => ({ x: p.x, y: p.y }));
  let next = pts.map((p) => ({ x: p.x, y: p.y }));

  const pass = (src: TracePoint[], dst: TracePoint[], factor: number): void => {
    for (let i = 0; i < n; i++) {
      const p = src[(i - 1 + n) % n];
      const c = src[i];
      const q = src[(i + 1) % n];
      dst[i].x = c.x + factor * (0.5 * (p.x + q.x) - c.x);
      dst[i].y = c.y + factor * (0.5 * (p.y + q.y) - c.y);
    }
  };

  for (let k = 0; k < passes; k++) {
    pass(curr, next, 0.5);
    pass(next, curr, -0.53);
  }
  return curr;
}

// ---------- Schneider least-squares cubic Bezier fitting ----------

interface Bez {
  p0: TracePoint;
  c1: TracePoint;
  c2: TracePoint;
  p3: TracePoint;
}

function bezPoint(b: Bez, t: number): TracePoint {
  const mt = 1 - t;
  const b0 = mt * mt * mt;
  const b1 = 3 * t * mt * mt;
  const b2 = 3 * t * t * mt;
  const b3 = t * t * t;
  return {
    x: b.p0.x * b0 + b.c1.x * b1 + b.c2.x * b2 + b.p3.x * b3,
    y: b.p0.y * b0 + b.c1.y * b1 + b.c2.y * b2 + b.p3.y * b3,
  };
}

function chordLengthParameterize(d: TracePoint[], first: number, last: number): Float64Array {
  const m = last - first + 1;
  const u = new Float64Array(m);
  for (let i = 1; i < m; i++) {
    const a = d[first + i - 1];
    const b = d[first + i];
    u[i] = u[i - 1] + Math.hypot(b.x - a.x, b.y - a.y);
  }
  const total = u[m - 1];
  if (total < 1e-9) {
    for (let i = 0; i < m; i++) u[i] = m > 1 ? i / (m - 1) : 0;
  } else {
    for (let i = 1; i < m; i++) u[i] /= total;
  }
  return u;
}

function generateBezier(
  d: TracePoint[],
  first: number,
  last: number,
  u: Float64Array,
  tHat1: TracePoint,
  tHat2: TracePoint
): Bez {
  const p0 = d[first];
  const p3 = d[last];
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;

  for (let i = 0; i < u.length; i++) {
    const t = u[i];
    const mt = 1 - t;
    const b0 = mt * mt * mt;
    const b1 = 3 * t * mt * mt;
    const b2 = 3 * t * t * mt;
    const b3 = t * t * t;
    const a1x = tHat1.x * b1;
    const a1y = tHat1.y * b1;
    const a2x = tHat2.x * b2;
    const a2y = tHat2.y * b2;
    c00 += a1x * a1x + a1y * a1y;
    c01 += a1x * a2x + a1y * a2y;
    c11 += a2x * a2x + a2y * a2y;
    const pt = d[first + i];
    const tx = pt.x - (p0.x * (b0 + b1) + p3.x * (b2 + b3));
    const ty = pt.y - (p0.y * (b0 + b1) + p3.y * (b2 + b3));
    x0 += a1x * tx + a1y * ty;
    x1 += a2x * tx + a2y * ty;
  }

  const det = c00 * c11 - c01 * c01;
  let al = 0;
  let ar = 0;
  if (Math.abs(det) > 1e-12) {
    al = (x0 * c11 - x1 * c01) / det;
    ar = (c00 * x1 - c01 * x0) / det;
  }

  const segLen = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  const minH = 0.16 * segLen;
  const maxH = 0.78 * segLen;
  if (!Number.isFinite(al) || al < minH || al > maxH) {
    al = segLen / 3;
  }
  if (!Number.isFinite(ar) || ar < minH || ar > maxH) {
    ar = segLen / 3;
  }

  // Tangent-triangle convexity bound: prevent c1 or c2 from shooting past the
  // intersection of the two endpoint tangent rays (which creates a sharp hook/pinch)
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const detT = tHat1.y * tHat2.x - tHat1.x * tHat2.y;
  if (Math.abs(detT) >= 0.5) {
    const s1 = (-dx * tHat2.y + dy * tHat2.x) / detT;
    const s2 = (tHat1.x * dy - tHat1.y * dx) / detT;
    if (s1 >= 0.2 * segLen && s2 >= 0.2 * segLen) {
      const lim1 = Math.max(0.24 * segLen, 0.85 * s1);
      const lim2 = Math.max(0.24 * segLen, 0.85 * s2);
      if (al > lim1) al = lim1;
      if (ar > lim2) ar = lim2;
    }
  }

  if (al + ar > 0.96 * segLen && segLen > 1e-6) {
    const scale = (0.92 * segLen) / (al + ar);
    al *= scale;
    ar *= scale;
  }

  return {
    p0,
    c1: { x: p0.x + tHat1.x * al, y: p0.y + tHat1.y * al },
    c2: { x: p3.x + tHat2.x * ar, y: p3.y + tHat2.y * ar },
    p3,
  };
}

function isFoldedOrOverextendedCubic(bez: Bez): boolean {
  const dx = bez.p3.x - bez.p0.x;
  const dy = bez.p3.y - bez.p0.y;
  const cdx = bez.c2.x - bez.c1.x;
  const cdy = bez.c2.y - bez.c1.y;
  if (dx * cdx + dy * cdy < 0) return true;
  if (Math.abs(dx) >= 2.0 && dx * cdx < -0.04 * dx * dx) return true;
  if (Math.abs(dy) >= 2.0 && dy * cdy < -0.04 * dy * dy) return true;
  return false;
}

function computeMaxError(
  d: TracePoint[],
  first: number,
  last: number,
  bez: Bez,
  u: Float64Array
): { maxDistSq: number; split: number } {
  let maxDistSq = 0;
  let split = (first + last) >> 1;
  for (let i = first + 1; i < last; i++) {
    const p = bezPoint(bez, u[i - first]);
    const dx = p.x - d[i].x;
    const dy = p.y - d[i].y;
    const dsq = dx * dx + dy * dy;
    if (dsq >= maxDistSq) {
      maxDistSq = dsq;
      split = i;
    }
  }
  split = Math.max(first + 1, Math.min(last - 1, split));
  return { maxDistSq, split };
}

function newtonRaphsonRoot(b: Bez, p: TracePoint, u: number): number {
  const q1 = [
    { x: 3 * (b.c1.x - b.p0.x), y: 3 * (b.c1.y - b.p0.y) },
    { x: 3 * (b.c2.x - b.c1.x), y: 3 * (b.c2.y - b.c1.y) },
    { x: 3 * (b.p3.x - b.c2.x), y: 3 * (b.p3.y - b.c2.y) },
  ];
  const q2 = [
    { x: 2 * (q1[1].x - q1[0].x), y: 2 * (q1[1].y - q1[0].y) },
    { x: 2 * (q1[2].x - q1[1].x), y: 2 * (q1[2].y - q1[1].y) },
  ];
  const qu = bezPoint(b, u);
  const mt = 1 - u;
  const q1u = {
    x: q1[0].x * mt * mt + q1[1].x * 2 * u * mt + q1[2].x * u * u,
    y: q1[0].y * mt * mt + q1[1].y * 2 * u * mt + q1[2].y * u * u,
  };
  const q2u = {
    x: q2[0].x * mt + q2[1].x * u,
    y: q2[0].y * mt + q2[1].y * u,
  };
  const dx = qu.x - p.x;
  const dy = qu.y - p.y;
  const num = dx * q1u.x + dy * q1u.y;
  const den = q1u.x * q1u.x + q1u.y * q1u.y + dx * q2u.x + dy * q2u.y;
  if (Math.abs(den) < 1e-12) return u;
  return Math.min(1, Math.max(0, u - num / den));
}

function fitCubicRec(
  d: TracePoint[],
  first: number,
  last: number,
  tHat1: TracePoint,
  tHat2: TracePoint,
  errSq: number,
  out: Bez[],
  depth: number
): void {
  const nPts = last - first + 1;
  if (nPts <= 2) {
    const p0 = d[first];
    const p3 = d[last];
    const dist = Math.hypot(p3.x - p0.x, p3.y - p0.y) / 3;
    out.push({
      p0,
      c1: { x: p0.x + tHat1.x * dist, y: p0.y + tHat1.y * dist },
      c2: { x: p3.x + tHat2.x * dist, y: p3.y + tHat2.y * dist },
      p3,
    });
    return;
  }

  let u = chordLengthParameterize(d, first, last);
  let bez = generateBezier(d, first, last, u, tHat1, tHat2);
  let { maxDistSq, split } = computeMaxError(d, first, last, bez, u);
  if (maxDistSq < errSq && !isFoldedOrOverextendedCubic(bez)) {
    out.push(bez);
    return;
  }

  if (maxDistSq < errSq * 9) {
    for (let it = 0; it < 8; it++) {
      const nu = new Float64Array(u.length);
      for (let i = 0; i < u.length; i++) {
        nu[i] = newtonRaphsonRoot(bez, d[first + i], u[i]);
      }
      u = nu;
      bez = generateBezier(d, first, last, u, tHat1, tHat2);
      ({ maxDistSq, split } = computeMaxError(d, first, last, bez, u));
      if (maxDistSq < errSq && !isFoldedOrOverextendedCubic(bez)) {
        out.push(bez);
        return;
      }
    }
  }

  if (depth > 48) {
    out.push(bez);
    return;
  }

  if (split <= first + 1 || split >= last - 1) {
    split = (first + last) >> 1;
  }

  const k1 = 1;
  const k2 = Math.max(1, Math.min(2, split - first, last - split));
  let center = normalize(
    0.65 * (d[split - k1].x - d[split + k1].x) + 0.35 * (d[split - k2].x - d[split + k2].x),
    0.65 * (d[split - k1].y - d[split + k1].y) + 0.35 * (d[split - k2].y - d[split + k2].y)
  );
  if (!Number.isFinite(center.x)) center = { x: 1, y: 0 };

  fitCubicRec(d, first, split, tHat1, center, errSq, out, depth + 1);
  fitCubicRec(d, split, last, { x: -center.x, y: -center.y }, tHat2, errSq, out, depth + 1);
}

export type OpenChainSegment =
  | { type: 'L'; x: number; y: number }
  | { type: 'C'; x: number; y: number; x1: number; y1: number; x2: number; y2: number };

/**
 * Fit an open chain whose two endpoints must not move (junctions shared by neighbouring
 * regions). Sharp bends split the chain, nearly straight pieces become lines and the rest
 * are Schneider cubics, so both faces of a shared interface can reuse the same commands.
 */
export function fitOpenChain(d: TracePoint[], tolerance: number, cornerDeg: number): OpenChainSegment[] {
  const n = d.length;
  const out: OpenChainSegment[] = [];
  if (n < 2) return out;
  const arm = Math.min(3, Math.max(1, (n - 1) >> 1));
  const turn = new Float64Array(n);
  for (let i = arm; i < n - arm; i++) {
    const ax = d[i].x - d[i - arm].x, ay = d[i].y - d[i - arm].y;
    const bx = d[i + arm].x - d[i].x, by = d[i + arm].y - d[i].y;
    turn[i] = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * 180 / Math.PI;
  }
  const breaks = [0];
  for (let i = arm; i < n - arm; i++) {
    if (turn[i] < cornerDeg) continue;
    let peak = true;
    for (let j = Math.max(arm, i - arm); j <= Math.min(n - arm - 1, i + arm); j++) {
      if (j !== i && (turn[j] > turn[i] || (turn[j] === turn[i] && j < i))) { peak = false; break; }
    }
    if (peak && i - breaks[breaks.length - 1] >= 2) breaks.push(i);
  }
  if (n - 1 - breaks[breaks.length - 1] < 2 && breaks.length > 1) breaks.pop();
  breaks.push(n - 1);
  // Classify each piece, then restore rounded corners where two straight pieces meet.
  const pts = d.slice();
  const pieceLine = (a: number, b: number) => {
    const lo = b - a > 6 ? a + 2 : a, hi = b - a > 6 ? b - 2 : b;
    let mx = 0, my = 0;
    for (let i = lo; i <= hi; i++) { mx += pts[i].x; my += pts[i].y; }
    const cnt = hi - lo + 1; mx /= cnt; my /= cnt;
    let sxx = 0, sxy = 0, syy = 0;
    for (let i = lo; i <= hi; i++) {
      const x = pts[i].x - mx, y = pts[i].y - my;
      sxx += x * x; sxy += x * y; syy += y * y;
    }
    const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { x: mx, y: my, dx: Math.cos(angle), dy: Math.sin(angle) };
  };
  const isLine = (a: number, b: number) => {
    const p = pts[a], q = pts[b];
    const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
    let deviation = 0;
    for (let i = a + 1; i < b; i++) {
      deviation = Math.max(deviation, len > 0
        ? Math.abs((pts[i].x - p.x) * dy - (pts[i].y - p.y) * dx) / len
        : Math.hypot(pts[i].x - p.x, pts[i].y - p.y));
    }
    return deviation <= tolerance * 0.75 || b - a < 3;
  };
  const flat = breaks.slice(1).map((b, k) => isLine(breaks[k], b));
  for (let k = 1; k + 1 < breaks.length; k++) {
    if (!flat[k - 1] || !flat[k]) continue;
    const l1 = pieceLine(breaks[k - 1], breaks[k]), l2 = pieceLine(breaks[k], breaks[k + 1]);
    const cross = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(cross) < 0.3) continue;
    const t = ((l2.x - l1.x) * l2.dy - (l2.y - l1.y) * l2.dx) / cross;
    const cx = l1.x + l1.dx * t, cy = l1.y + l1.dy * t;
    if (Math.hypot(cx - pts[breaks[k]].x, cy - pts[breaks[k]].y) <= 1.6) pts[breaks[k]] = { x: cx, y: cy };
  }
  for (let k = 0; k + 1 < breaks.length; k++) {
    const a = breaks[k], b = breaks[k + 1];
    const p = pts[a], q = pts[b];
    if (flat[k]) {
      out.push({ type: 'L', x: q.x, y: q.y });
      continue;
    }
    const m = Math.min(3, b - a);
    const beziers: Bez[] = [];
    fitCubicRec(pts, a, b, normalize(pts[a + m].x - p.x, pts[a + m].y - p.y),
      normalize(pts[b - m].x - q.x, pts[b - m].y - q.y), tolerance * tolerance, beziers, 0);
    for (const c of beziers) out.push({ type: 'C', x: c.p3.x, y: c.p3.y, x1: c.c1.x, y1: c.c1.y, x2: c.c2.x, y2: c.c2.y });
  }
  return out;
}

function openChainPointAtArc(d: TracePoint[], s: number): TracePoint {
  let acc = 0;
  for (let i = 1; i < d.length; i++) {
    const a = d[i - 1];
    const b = d[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (acc + len >= s && len > 1e-9) {
      const f = (s - acc) / len;
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
    acc += len;
  }
  return { x: d[d.length - 1].x, y: d[d.length - 1].y };
}

function openChainLength(d: TracePoint[]): number {
  let acc = 0;
  for (let i = 1; i < d.length; i++) {
    acc += Math.hypot(d[i].x - d[i - 1].x, d[i].y - d[i - 1].y);
  }
  return acc;
}

function perpDistance(p: TracePoint, a: TracePoint, b: TracePoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
}

function rdp(d: TracePoint[], first: number, last: number, eps: number, keep: Uint8Array): void {
  if (last <= first + 1) return;
  let maxD = 0;
  let idx = -1;
  for (let i = first + 1; i < last; i++) {
    const dist = perpDistance(d[i], d[first], d[last]);
    if (dist > maxD) {
      maxD = dist;
      idx = i;
    }
  }
  if (idx >= 0 && maxD > eps) {
    keep[idx] = 1;
    rdp(d, first, idx, eps, keep);
    rdp(d, idx, last, eps, keep);
  }
}

// ---------- Corner Intersection Restoration & Straight-Stem Decomposition ----------

interface Span {
  pts: TracePoint[];
  atCorner: boolean;
  tStart: TracePoint | null;
  tEnd: TracePoint | null;
  isLine: boolean;
}

function isFlatShortCap(pts: TracePoint[], len: number, otherLen: number): boolean {
  if (len < 4.2) return true;
  if (len >= 7.8 || otherLen < len * 1.45 || pts.length < 2) return false;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    if (perpDistance(pts[i], first, last) > 0.45) return false;
  }
  return true;
}

/**
 * Restores sharp corners that were slightly beveled by anti-aliasing:
 * For each corner between consecutive spans, extrapolates the incoming tangent ray
 * (before the ~0.75px bevel) and the outgoing tangent ray (after the ~0.75px bevel),
 * intersects them, and trims the beveled sample vertices.
 */
function sharpenCornerSpans(spans: Span[]): void {
  const cc = spans.length;
  if (cc < 2) return;

  const spanLens = spans.map((sp) => openChainLength(sp.pts));
  const sharpVertices: TracePoint[] = new Array(cc);
  const trimPrevDist = new Float64Array(cc);
  const trimCurrDist = new Float64Array(cc);

  for (let j = 0; j < cc; j++) {
    const prevIdx = (j - 1 + cc) % cc;
    const spPrev = spans[prevIdx];
    const spCurr = spans[j];
    const lenPrev = spanLens[prevIdx];
    const lenCurr = spanLens[j];
    const minLen = Math.min(lenPrev, lenCurr);
    const rawCorner = spCurr.pts[0];

    if (minLen < 1.15) {
      sharpVertices[j] = { x: rawCorner.x, y: rawCorner.y };
      continue;
    }

    const prevIsShortCap = isFlatShortCap(spPrev.pts, lenPrev, lenCurr);
    const currIsShortCap = isFlatShortCap(spCurr.pts, lenCurr, lenPrev);

    let dNearPrev = prevIsShortCap
      ? lenPrev * 0.28
      : currIsShortCap
        ? Math.min(1.32, lenPrev * 0.26)
        : 0.85;
    let dFarPrev = prevIsShortCap
      ? lenPrev * 0.78
      : Math.min(3.2, Math.max(dNearPrev + 0.65, lenPrev * 0.68));
    let a0 = openChainPointAtArc(spPrev.pts, lenPrev - dFarPrev);
    let a1 = openChainPointAtArc(spPrev.pts, lenPrev - dNearPrev);
    let uIn = normalize(a1.x - a0.x, a1.y - a0.y);

    let dNearCurr = currIsShortCap
      ? lenCurr * 0.28
      : prevIsShortCap
        ? Math.min(1.32, lenCurr * 0.26)
        : 0.85;
    let dFarCurr = currIsShortCap
      ? lenCurr * 0.78
      : Math.min(3.2, Math.max(dNearCurr + 0.65, lenCurr * 0.68));
    let b1 = openChainPointAtArc(spCurr.pts, dNearCurr);
    let b2 = openChainPointAtArc(spCurr.pts, dFarCurr);
    let uOut = normalize(b2.x - b1.x, b2.y - b1.y);

    // If one arm is a short cap (~1.2-3.8px) and nearly H/V, snap its ray to exact H/V
    if (prevIsShortCap && !currIsShortCap) {
      if (Math.abs(uIn.y) <= 0.32 && Math.abs(uOut.x) <= 0.28) {
        uIn = { x: uIn.x >= 0 ? 1 : -1, y: 0 };
      } else if (Math.abs(uIn.x) <= 0.32 && Math.abs(uOut.y) <= 0.28) {
        uIn = { x: 0, y: uIn.y >= 0 ? 1 : -1 };
      }
    } else if (currIsShortCap && !prevIsShortCap) {
      if (Math.abs(uOut.y) <= 0.32 && Math.abs(uIn.x) <= 0.28) {
        uOut = { x: uOut.x >= 0 ? 1 : -1, y: 0 };
      } else if (Math.abs(uOut.x) <= 0.32 && Math.abs(uIn.y) <= 0.28) {
        uOut = { x: 0, y: uOut.y >= 0 ? 1 : -1 };
      }
    }

    // For acute V-crotches/apexes between two longer arms (e.g. inner V-crotches of "M", "N", "V"),
    // sample beyond the deeper (~1.25px) crotch anti-aliasing fillet
    const isAcuteLong = minLen >= 5.0 && uIn.x * uOut.x + uIn.y * uOut.y < -0.35;
    if (isAcuteLong) {
      dNearPrev = Math.min(1.28, lenPrev * 0.26);
      dFarPrev = Math.min(4.2, lenPrev * 0.72);
      a0 = openChainPointAtArc(spPrev.pts, lenPrev - dFarPrev);
      a1 = openChainPointAtArc(spPrev.pts, lenPrev - dNearPrev);
      uIn = normalize(a1.x - a0.x, a1.y - a0.y);

      dNearCurr = Math.min(1.28, lenCurr * 0.26);
      dFarCurr = Math.min(4.2, lenCurr * 0.72);
      b1 = openChainPointAtArc(spCurr.pts, dNearCurr);
      b2 = openChainPointAtArc(spCurr.pts, dFarCurr);
      uOut = normalize(b2.x - b1.x, b2.y - b1.y);
    }

    // Intersect ray a1 + t1 * uIn with ray b1 - t2 * uOut
    const det = uIn.x * uOut.y - uIn.y * uOut.x;
    const minDet = isAcuteLong ? 0.14 : 0.24;
    if (Math.abs(det) >= minDet) {
      const rhsX = b1.x - a1.x;
      const rhsY = b1.y - a1.y;
      const t1 = (rhsX * uOut.y - rhsY * uOut.x) / det;
      const t2 = (uIn.x * rhsY - uIn.y * rhsX) / det;
      const maxRay1 = isAcuteLong ? 3.8 : dNearPrev + 1.45;
      const maxRay2 = isAcuteLong ? 3.8 : dNearCurr + 1.45;
      const maxShift = isAcuteLong
        ? 2.8
        : minLen >= 4.5
          ? 1.55
          : Math.max(1.32, minLen * 0.55);

      if (t1 >= -0.18 && t1 <= maxRay1 && t2 >= -0.18 && t2 <= maxRay2) {
        const ix = a1.x + t1 * uIn.x;
        const iy = a1.y + t1 * uIn.y;
        const shift = Math.hypot(ix - rawCorner.x, iy - rawCorner.y);
        if (shift <= maxShift) {
          sharpVertices[j] = { x: ix, y: iy };
          trimPrevDist[prevIdx] = dNearPrev;
          trimCurrDist[j] = dNearCurr;
          continue;
        }
      }
    }

    sharpVertices[j] = { x: rawCorner.x, y: rawCorner.y };
  }

  for (let j = 0; j < cc; j++) {
    const sp = spans[j];
    const startPt = sharpVertices[j];
    const endPt = sharpVertices[(j + 1) % cc];
    const cutStart = trimCurrDist[j];
    const cutEnd = trimPrevDist[j];

    const d = sp.pts;
    const m = d.length;
    const cum = new Float64Array(m);
    for (let k = 1; k < m; k++) {
      cum[k] = cum[k - 1] + Math.hypot(d[k].x - d[k - 1].x, d[k].y - d[k - 1].y);
    }
    const total = cum[m - 1];

    const nextPts: TracePoint[] = [{ x: startPt.x, y: startPt.y }];
    for (let k = 1; k < m - 1; k++) {
      if (cum[k] > cutStart + 0.05 && cum[k] < total - cutEnd - 0.05) {
        nextPts.push(d[k]);
      }
    }
    nextPts.push({ x: endPt.x, y: endPt.y });
    sp.pts = nextPts;
  }
}

/**
 * Predictive Small-Glyph Terminal & Cap Reconstructor:
 * Handles narrow (~1.4-2.8px) stroke terminals on small letters ("M", "U", "S", "I", "C")
 * when raster anti-aliasing rounded either one or both 90-deg corners of a stroke end:
 *  1. Hairpin Terminal Predictor (0 corners detected at a stroke end, e.g. top-right of "S"):
 *     Detects ~180-deg stroke-end turnarounds over a narrow width w in [1.1, 3.3]px and
 *     reconstructs the two sharp terminal corners C1, C2 and the straight cap [C1, C2].
 *  2. Single-Corner Cap Predictor (1 corner detected at a stroke end, 2nd corner missed):
 *     Detects when a span begins or ends with a ~1.1-2.8px cap turning ~70-110 deg onto
 *     a stroke edge, intersects the cap line with the stroke edge, and emits the straight cap.
 */
function predictSmallGlyphTerminals(spans: Span[]): Span[] {
  // Pass 1: Hairpin 180-deg stroke terminal turnarounds inside curved spans
  const pass1: Span[] = [];
  for (const sp of spans) {
    if (sp.isLine || sp.pts.length < 8) {
      pass1.push(sp);
      continue;
    }
    const d = sp.pts;
    const m = d.length;
    const cum = new Float64Array(m);
    for (let k = 1; k < m; k++) {
      cum[k] = cum[k - 1] + Math.hypot(d[k].x - d[k - 1].x, d[k].y - d[k - 1].y);
    }
    const total = cum[m - 1];
    if (total < 8.5) {
      pass1.push(sp);
      continue;
    }

    let bestIdx = -1;
    let bestDot = -0.78;
    for (let i = 3; i <= m - 4; i++) {
      const s = cum[i];
      if (s < 3.2 || s > total - 3.2) continue;
      const a0 = openChainPointAtArc(d, s - 3.1);
      const a1 = openChainPointAtArc(d, s - 1.15);
      const b1 = openChainPointAtArc(d, s + 1.15);
      const b0 = openChainPointAtArc(d, s + 3.1);
      const width = Math.hypot(b1.x - a1.x, b1.y - a1.y);
      if (width < 1.05 || width > 3.35) continue;

      const uIn = normalize(a1.x - a0.x, a1.y - a0.y);
      const uOut = normalize(b0.x - b1.x, b0.y - b1.y);
      const dot = uIn.x * uOut.x + uIn.y * uOut.y;
      if (dot < bestDot) {
        bestDot = dot;
        bestIdx = i;
      }
    }

    if (bestIdx >= 3) {
      const s = cum[bestIdx];
      const a0 = openChainPointAtArc(d, s - 3.1);
      const a1 = openChainPointAtArc(d, s - 1.15);
      const b1 = openChainPointAtArc(d, s + 1.15);
      const b0 = openChainPointAtArc(d, s + 3.1);
      const uIn = normalize(a1.x - a0.x, a1.y - a0.y);
      const uOut = normalize(b0.x - b1.x, b0.y - b1.y);
      const axis = normalize(uIn.x - uOut.x, uIn.y - uOut.y);

      let pTip = d[bestIdx];
      let maxProj = -Infinity;
      const iStart = Math.max(1, bestIdx - 2);
      const iEnd = Math.min(m - 2, bestIdx + 2);
      for (let k = iStart; k <= iEnd; k++) {
        const proj = d[k].x * axis.x + d[k].y * axis.y;
        if (proj > maxProj) {
          maxProj = proj;
          pTip = d[k];
        }
      }

      const shA = openChainPointAtArc(d, s - 0.6);
      const shB = openChainPointAtArc(d, s + 0.6);
      let tCap = normalize(shB.x - shA.x, shB.y - shA.y);
      if (Math.abs(tCap.x * axis.x + tCap.y * axis.y) > 0.55) {
        tCap = { x: -axis.y, y: axis.x };
      }
      if (Math.abs(tCap.y) <= 0.24) tCap = { x: 1, y: 0 };
      else if (Math.abs(tCap.x) <= 0.24) tCap = { x: 0, y: 1 };

      const c1 = intersectLines(a1, uIn, pTip, tCap);
      const c2 = intersectLines(b1, uOut, pTip, tCap);
      const capLen = c1 && c2 ? Math.hypot(c2.x - c1.x, c2.y - c1.y) : 0;
      if (c1 && c2 && capLen >= 0.95 && capLen <= 3.6) {
        const leftPts: TracePoint[] = [];
        for (let k = 0; k < bestIdx; k++) {
          if (cum[k] <= s - 0.95) leftPts.push(d[k]);
        }
        leftPts.push(c1);

        const rightPts: TracePoint[] = [c2];
        for (let k = bestIdx + 1; k < m; k++) {
          if (cum[k] >= s + 0.95) rightPts.push(d[k]);
        }

        if (leftPts.length >= 2 && rightPts.length >= 2) {
          pass1.push({
            pts: leftPts,
            atCorner: sp.atCorner,
            tStart: sp.tStart,
            tEnd: null,
            isLine: false,
          });
          pass1.push({
            pts: [c1, c2],
            atCorner: true,
            tStart: null,
            tEnd: null,
            isLine: true,
          });
          pass1.push({
            pts: rightPts,
            atCorner: true,
            tStart: null,
            tEnd: sp.tEnd,
            isLine: false,
          });
          continue;
        }
      }
    }

    pass1.push(sp);
  }

  // Pass 2: Complete missing second corner on ~1.2-2.85px caps at start or end of a span
  // (only when the adjacent span is NOT already a short cap)
  const out: Span[] = [];
  const p1Len = pass1.length;
  const p1Lens = pass1.map((s) => openChainLength(s.pts));

  for (let idx = 0; idx < p1Len; idx++) {
    const sp = pass1[idx];
    if (sp.isLine || sp.pts.length < 6) {
      out.push(sp);
      continue;
    }

    const prevLen = p1Lens[(idx - 1 + p1Len) % p1Len];
    const nextLen = p1Lens[(idx + 1) % p1Len];

    let d = sp.pts;
    let atCornerCurr = sp.atCorner;
    let tStartCurr = sp.tStart;

    const getCum = (pts: TracePoint[]): Float64Array => {
      const c = new Float64Array(pts.length);
      for (let i = 1; i < pts.length; i++) {
        c[i] = c[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      }
      return c;
    };

    // Check start of span for a short un-split cap when prevSpan is a long stroke edge
    let cum = getCum(d);
    let total = cum[d.length - 1];
    if (atCornerCurr && total >= 6.0 && prevLen >= 4.2) {
      const pCap1 = openChainPointAtArc(d, 1.15);
      let capStraight = true;
      for (let i = 1; i < d.length && cum[i] < 1.15; i++) {
        if (perpDistance(d[i], d[0], pCap1) > 0.24) {
          capStraight = false;
          break;
        }
      }
      if (capStraight) {
        const rawUCap = normalize(pCap1.x - d[0].x, pCap1.y - d[0].y);
        const e0 = openChainPointAtArc(d, 2.05);
        const e1 = openChainPointAtArc(d, Math.min(total, 3.65));
        const rawUEdge = normalize(e1.x - e0.x, e1.y - e0.y);
        const rawCross = Math.abs(rawUCap.x * rawUEdge.y - rawUCap.y * rawUEdge.x);
        const rawDot = Math.abs(rawUCap.x * rawUEdge.x + rawUCap.y * rawUEdge.y);

        let uCap = rawUCap;
        if (Math.abs(uCap.y) <= 0.26) uCap = { x: uCap.x >= 0 ? 1 : -1, y: 0 };
        else if (Math.abs(uCap.x) <= 0.26) uCap = { x: 0, y: uCap.y >= 0 ? 1 : -1 };

        let uEdge = rawUEdge;
        if (Math.abs(uEdge.x) <= 0.14) uEdge = { x: 0, y: uEdge.y >= 0 ? 1 : -1 };
        else if (Math.abs(uEdge.y) <= 0.14) uEdge = { x: uEdge.x >= 0 ? 1 : -1, y: 0 };

        if (rawCross >= 0.58 && rawDot <= 0.81) {
          const cInt = intersectLines(d[0], uCap, e0, uEdge);
          const capLen = cInt ? Math.hypot(cInt.x - d[0].x, cInt.y - d[0].y) : 0;
          const edgeBack = cInt ? Math.hypot(e0.x - cInt.x, e0.y - cInt.y) : 99;
          const fwd = cInt ? (cInt.x - d[0].x) * uCap.x + (cInt.y - d[0].y) * uCap.y : -1;
          const cornerPt =
            cInt && fwd > 0 && capLen >= 1.2 && capLen <= 3.35 && edgeBack <= 2.35
              ? cInt
              : openChainPointAtArc(d, 1.85);
          const effCapLen = Math.hypot(cornerPt.x - d[0].x, cornerPt.y - d[0].y);

          if (effCapLen >= 1.2 && effCapLen <= 3.35) {
            out.push({
              pts: [d[0], cornerPt],
              atCorner: atCornerCurr,
              tStart: null,
              tEnd: null,
              isLine: true,
            });
            const cutArc = Math.max(2.15, effCapLen + 0.45);
            const rem: TracePoint[] = [{ x: cornerPt.x, y: cornerPt.y }];
            for (let i = 1; i < d.length; i++) {
              if (cum[i] >= cutArc || i === d.length - 1) rem.push(d[i]);
            }
            d = rem;
            atCornerCurr = true;
            tStartCurr = null;
          }
        }
      }
    }

    // Check end of span for a short un-split cap when nextSpan is a long stroke edge
    cum = getCum(d);
    total = cum[d.length - 1];
    let suffixCap: Span | null = null;
    if (d.length >= 6 && total >= 6.0 && nextLen >= 4.2) {
      const pLast = d[d.length - 1];
      const pCap0 = openChainPointAtArc(d, total - 1.15);
      let capStraight = true;
      for (let i = d.length - 2; i >= 1 && cum[i] > total - 1.15; i--) {
        if (perpDistance(d[i], pCap0, pLast) > 0.24) {
          capStraight = false;
          break;
        }
      }
      if (capStraight) {
        const rawUCap = normalize(pLast.x - pCap0.x, pLast.y - pCap0.y);
        const e0 = openChainPointAtArc(d, Math.max(0, total - 3.65));
        const e1 = openChainPointAtArc(d, total - 2.05);
        const rawUEdge = normalize(e1.x - e0.x, e1.y - e0.y);
        const rawCross = Math.abs(rawUCap.x * rawUEdge.y - rawUCap.y * rawUEdge.x);
        const rawDot = Math.abs(rawUCap.x * rawUEdge.x + rawUCap.y * rawUEdge.y);

        let uCap = rawUCap;
        if (Math.abs(uCap.y) <= 0.26) uCap = { x: uCap.x >= 0 ? 1 : -1, y: 0 };
        else if (Math.abs(uCap.x) <= 0.26) uCap = { x: 0, y: uCap.y >= 0 ? 1 : -1 };

        let uEdge = rawUEdge;
        if (Math.abs(uEdge.x) <= 0.14) uEdge = { x: 0, y: uEdge.y >= 0 ? 1 : -1 };
        else if (Math.abs(uEdge.y) <= 0.14) uEdge = { x: uEdge.x >= 0 ? 1 : -1, y: 0 };

        if (rawCross >= 0.58 && rawDot <= 0.81) {
          const cInt = intersectLines(e1, uEdge, pLast, uCap);
          const capLen = cInt ? Math.hypot(pLast.x - cInt.x, pLast.y - cInt.y) : 0;
          const edgeBack = cInt ? Math.hypot(cInt.x - e1.x, cInt.y - e1.y) : 99;
          const fwd = cInt ? (pLast.x - cInt.x) * uCap.x + (pLast.y - cInt.y) * uCap.y : -1;
          const cornerPt =
            cInt && fwd > 0 && capLen >= 1.2 && capLen <= 3.35 && edgeBack <= 2.35
              ? cInt
              : openChainPointAtArc(d, total - 1.85);
          const effCapLen = Math.hypot(pLast.x - cornerPt.x, pLast.y - cornerPt.y);

          if (effCapLen >= 1.2 && effCapLen <= 3.35) {
            const cutArc = total - Math.max(2.15, effCapLen + 0.45);
            const rem: TracePoint[] = [];
            for (let i = 0; i < d.length - 1; i++) {
              if (cum[i] <= cutArc || i === 0) rem.push(d[i]);
            }
            rem.push({ x: cornerPt.x, y: cornerPt.y });
            d = rem;
            suffixCap = {
              pts: [cornerPt, pLast],
              atCorner: true,
              tStart: null,
              tEnd: null,
              isLine: true,
            };
          }
        }
      }
    }

    if (d.length >= 2) {
      out.push({
        pts: d,
        atCorner: atCornerCurr,
        tStart: tStartCurr,
        tEnd: suffixCap ? null : sp.tEnd,
        isLine: false,
      });
    }
    if (suffixCap) {
      out.push(suffixCap);
    }
  }

  return out;
}

/**
 * Splits spans where a straight horizontal or vertical stem/bar transitions
 * tangent-continuously (G1) into a curved bowl (as in "U", "R", "D", "P", "B").
 * Pulls the split index back to the exact inflection/tangent junction before the
 * curve begins bending inward and symmetrizes bilateral U-bowls so left and right
 * stems transition at the exact same height.
 */
function splitCornerAnchoredStraightRuns(spans: Span[], lineTol: number): Span[] {
  const out: Span[] = [];
  const hvSin = Math.sin((3.4 * Math.PI) / 180);
  const strictTol = Math.min(0.22, lineTol * 0.68);
  const minRunLen = 3.2;

  for (const sp of spans) {
    if (sp.isLine || sp.pts.length < 7) {
      out.push(sp);
      continue;
    }

    const d = sp.pts.map((p) => ({ x: p.x, y: p.y }));
    const m = d.length;

    // 1. Check for a corner-anchored H/V straight prefix d[0 .. kPrefix]
    let kPrefix = 0;
    let prefixStartIdx = 0;
    const maxSIdx = m >= 10 ? 2 : m >= 8 ? 1 : 0;
    for (let sIdx = 0; sIdx <= maxSIdx; sIdx++) {
      if (sIdx > 0 && Math.hypot(d[sIdx].x - d[0].x, d[sIdx].y - d[0].y) > 2.6) continue;
      let candK = 0;
      for (let k = sIdx + 3; k <= m - 3; k++) {
        const pRef = d[sIdx];
        const pk = d[k];
        const dx = pk.x - pRef.x;
        const dy = pk.y - pRef.y;
        const len = Math.hypot(dx, dy);
        if (len < minRunLen) continue;
        const isHV = Math.abs(dx) <= len * hvSin || Math.abs(dy) <= len * hvSin;
        if (!isHV) continue;
        const isVertRef = Math.abs(dx) <= Math.abs(dy);
        if (
          sIdx > 0 &&
          Math.abs((isVertRef ? d[0].x - pRef.x : d[0].y - pRef.y)) > 0.95
        ) {
          continue;
        }

        let maxDev = 0;
        for (let i = sIdx + 1; i < k; i++) {
          const dv = perpDistance(d[i], pRef, pk);
          if (dv > maxDev) maxDev = dv;
        }
        if (maxDev <= strictTol) {
          candK = k;
        } else if (candK > 0) {
          break;
        }
      }
      if (candK - sIdx > kPrefix - prefixStartIdx) {
        kPrefix = candK;
        prefixStartIdx = sIdx;
        if (sIdx === 0 && kPrefix >= 6) break;
      }
    }

    let prefixVertical = false;
    let prefixCoord = 0;
    if (kPrefix > 0) {
      const pRef = d[prefixStartIdx];
      const pk = d[kPrefix];
      prefixVertical = Math.abs(pk.x - pRef.x) <= Math.abs(pk.y - pRef.y) * hvSin;
      const coreEnd = Math.max(prefixStartIdx, Math.floor(prefixStartIdx + (kPrefix - prefixStartIdx) * 0.65));
      let sum = 0;
      let cnt = 0;
      for (let i = prefixStartIdx; i <= coreEnd; i++) {
        sum += prefixVertical ? d[i].x : d[i].y;
        cnt++;
      }
      prefixCoord = cnt > 0 ? sum / cnt : prefixVertical ? pRef.x : pRef.y;

      const devAt = (idx: number): number =>
        Math.abs((prefixVertical ? d[idx].x : d[idx].y) - prefixCoord);
      while (kPrefix > prefixStartIdx + 2 && devAt(kPrefix) > 0.11) {
        kPrefix--;
      }
      if (Math.hypot(d[kPrefix].x - d[0].x, d[kPrefix].y - d[0].y) < minRunLen) {
        kPrefix = 0;
      }
    }

    // 2. Check for a corner-anchored H/V straight suffix d[kSuffix .. m - 1]
    let kSuffix = m - 1;
    let suffixEndIdx = m - 1;
    const minSuffixIdx = Math.max(2, kPrefix + 2);
    const minEIdx = m >= 10 ? m - 3 : m >= 8 ? m - 2 : m - 1;
    for (let eIdx = m - 1; eIdx >= minEIdx; eIdx--) {
      if (eIdx < m - 1 && Math.hypot(d[m - 1].x - d[eIdx].x, d[m - 1].y - d[eIdx].y) > 2.6) continue;
      let candK = m - 1;
      for (let k = eIdx - 3; k >= minSuffixIdx; k--) {
        const pk = d[k];
        const pEnd = d[eIdx];
        const dx = pEnd.x - pk.x;
        const dy = pEnd.y - pk.y;
        const len = Math.hypot(dx, dy);
        if (len < minRunLen) continue;
        const isHV = Math.abs(dx) <= len * hvSin || Math.abs(dy) <= len * hvSin;
        if (!isHV) continue;
        const isVertRef = Math.abs(dx) <= Math.abs(dy);
        if (
          eIdx < m - 1 &&
          Math.abs((isVertRef ? d[m - 1].x - pEnd.x : d[m - 1].y - pEnd.y)) > 0.95
        ) {
          continue;
        }

        let maxDev = 0;
        for (let i = k + 1; i < eIdx; i++) {
          const dv = perpDistance(d[i], pk, pEnd);
          if (dv > maxDev) maxDev = dv;
        }
        if (maxDev <= strictTol) {
          candK = k;
        } else if (candK < m - 1) {
          break;
        }
      }
      if (eIdx - candK > suffixEndIdx - kSuffix) {
        kSuffix = candK;
        suffixEndIdx = eIdx;
        if (eIdx === m - 1 && m - 1 - kSuffix >= 6) break;
      }
    }

    let suffixVertical = false;
    let suffixCoord = 0;
    if (kSuffix < m - 1 && kSuffix > kPrefix) {
      const pk = d[kSuffix];
      const pEnd = d[suffixEndIdx];
      suffixVertical = Math.abs(pEnd.x - pk.x) <= Math.abs(pEnd.y - pk.y) * hvSin;
      const coreStart = Math.min(suffixEndIdx, Math.ceil(kSuffix + (suffixEndIdx - kSuffix) * 0.35));
      let sum = 0;
      let cnt = 0;
      for (let i = coreStart; i <= suffixEndIdx; i++) {
        sum += suffixVertical ? d[i].x : d[i].y;
        cnt++;
      }
      suffixCoord = cnt > 0 ? sum / cnt : suffixVertical ? pEnd.x : pEnd.y;

      const devAt = (idx: number): number =>
        Math.abs((suffixVertical ? d[idx].x : d[idx].y) - suffixCoord);
      while (kSuffix < suffixEndIdx - 2 && devAt(kSuffix) > 0.11) {
        kSuffix++;
      }
      if (Math.hypot(d[m - 1].x - d[kSuffix].x, d[m - 1].y - d[kSuffix].y) < minRunLen) {
        kSuffix = m - 1;
      }
    }

    if (kPrefix === 0 && kSuffix === m - 1) {
      out.push(sp);
      continue;
    }

    // Symmetrize bilateral vertical U-bowls (e.g. outer and inner contours of "U")
    if (kPrefix > 0 && kSuffix < m - 1 && prefixVertical && suffixVertical) {
      if (Math.abs(d[0].y - d[m - 1].y) <= 1.5) {
        const yTop = 0.5 * (d[0].y + d[m - 1].y);
        d[0].y = yTop;
        d[m - 1].y = yTop;
      }
      if (Math.abs(d[kPrefix].y - d[kSuffix].y) <= 5.5) {
        const dirY = d[kPrefix].y >= d[0].y ? 1 : -1;
        while (
          kPrefix + 1 < kSuffix - 3 &&
          (d[kSuffix].y - d[kPrefix].y) * dirY > 0.35 &&
          Math.abs(d[kPrefix + 1].x - prefixCoord) <= 0.22
        ) {
          kPrefix++;
        }
        while (
          kSuffix - 1 > kPrefix + 3 &&
          (d[kPrefix].y - d[kSuffix].y) * dirY > 0.35 &&
          Math.abs(d[kSuffix - 1].x - suffixCoord) <= 0.22
        ) {
          kSuffix--;
        }
        const yJunc = 0.5 * (d[kPrefix].y + d[kSuffix].y);
        while (kPrefix + 1 < kSuffix - 2 && (d[kPrefix + 1].y - yJunc) * dirY <= 0.15) {
          kPrefix++;
        }
        while (kSuffix - 1 > kPrefix + 2 && (d[kSuffix - 1].y - yJunc) * dirY <= 0.15) {
          kSuffix--;
        }
        d[kPrefix].y = yJunc;
        d[kSuffix].y = yJunc;
      }
    }

    let curveStartIdx = 0;
    let curveAtCorner = sp.atCorner;
    let curveTStart = sp.tStart;

    if (kPrefix > 0) {
      const p0 = d[0];
      const pk = d[kPrefix];
      if (prefixVertical) {
        const shift = prefixCoord - pk.x;
        p0.x = prefixCoord;
        pk.x = prefixCoord;
        if (out.length > 0) {
          const prevPts = out[out.length - 1].pts;
          if (prevPts.length > 0) prevPts[prevPts.length - 1].x = prefixCoord;
        }
        const weights = [0.7, 0.42, 0.18];
        for (let w = 0; w < weights.length; w++) {
          const idx = kPrefix + 1 + w;
          if (idx < kSuffix) d[idx].x += shift * weights[w];
        }
      } else {
        const shift = prefixCoord - pk.y;
        p0.y = prefixCoord;
        pk.y = prefixCoord;
        if (out.length > 0) {
          const prevPts = out[out.length - 1].pts;
          if (prevPts.length > 0) prevPts[prevPts.length - 1].y = prefixCoord;
        }
        const weights = [0.7, 0.42, 0.18];
        for (let w = 0; w < weights.length; w++) {
          const idx = kPrefix + 1 + w;
          if (idx < kSuffix) d[idx].y += shift * weights[w];
        }
      }
      out.push({
        pts: [p0, pk],
        atCorner: sp.atCorner,
        tStart: null,
        tEnd: null,
        isLine: true,
      });
      curveStartIdx = kPrefix;
      curveAtCorner = false;
      curveTStart = normalize(pk.x - p0.x, pk.y - p0.y);
    }

    let curveEndIdx = m - 1;
    let curveTEnd = sp.tEnd;
    let suffixSpan: Span | null = null;

    if (kSuffix < m - 1 && kSuffix > curveStartIdx) {
      const pk = d[kSuffix];
      const pEnd = d[m - 1];
      if (suffixVertical) {
        const shift = suffixCoord - pk.x;
        pk.x = suffixCoord;
        pEnd.x = suffixCoord;
        const weights = [0.7, 0.42, 0.18];
        for (let w = 0; w < weights.length; w++) {
          const idx = kSuffix - 1 - w;
          if (idx > curveStartIdx) d[idx].x += shift * weights[w];
        }
      } else {
        const shift = suffixCoord - pk.y;
        pk.y = suffixCoord;
        pEnd.y = suffixCoord;
        const weights = [0.7, 0.42, 0.18];
        for (let w = 0; w < weights.length; w++) {
          const idx = kSuffix - 1 - w;
          if (idx > curveStartIdx) d[idx].y += shift * weights[w];
        }
      }
      const dirSuffix = normalize(pEnd.x - pk.x, pEnd.y - pk.y);
      curveTEnd = { x: -dirSuffix.x, y: -dirSuffix.y };
      curveEndIdx = kSuffix;
      suffixSpan = {
        pts: [pk, pEnd],
        atCorner: false,
        tStart: null,
        tEnd: null,
        isLine: true,
      };
    }

    const curvePts = d.slice(curveStartIdx, curveEndIdx + 1);
    if (curvePts.length >= 2) {
      out.push({
        pts: curvePts,
        atCorner: curveAtCorner,
        tStart: curveTStart,
        tEnd: curveTEnd,
        isLine: false,
      });
    }
    if (suffixSpan) {
      out.push(suffixSpan);
    }
  }

  return out;
}

/**
 * Equalizes stem widths, concentric tangent junction heights, and bottom bowl
 * thickness on canonical 8-span "U" glyphs (2 horizontal top caps, 4 vertical
 * stems, and 2 symmetric bottom bowls) so stroke thickness is 100% uniform.
 */
function equalizeCanonicalUThickness(spans: Span[], thinStroke: boolean): void {
  if (spans.length !== 8) return;

  const vertIndices: number[] = [];
  const horizIndices: number[] = [];
  const bowlIndices: number[] = [];

  for (let i = 0; i < 8; i++) {
    const sp = spans[i];
    const p0 = sp.pts[0];
    const p1 = sp.pts[sp.pts.length - 1];
    if (sp.isLine) {
      if (Math.abs(p1.x - p0.x) <= 1e-3 && Math.abs(p1.y - p0.y) >= 3.0) {
        vertIndices.push(i);
      } else if (Math.abs(p1.y - p0.y) <= 1e-3 && Math.abs(p1.x - p0.x) >= 0.8) {
        horizIndices.push(i);
      }
    } else if (sp.pts.length >= 5) {
      bowlIndices.push(i);
    }
  }

  if (vertIndices.length !== 4 || horizIndices.length !== 2 || bowlIndices.length !== 2) {
    return;
  }

  const vSorted = vertIndices.slice().sort((a, b) => spans[a].pts[0].x - spans[b].pts[0].x);
  const [iOL, iIL, iIR, iOR] = vSorted;
  const xOL = spans[iOL].pts[0].x;
  const xIL = spans[iIL].pts[0].x;
  const xIR = spans[iIR].pts[0].x;
  const xOR = spans[iOR].pts[0].x;

  const wL = xIL - xOL;
  const wR = xOR - xIR;
  if (wL <= 0.8 || wR <= 0.8 || Math.abs(wL - wR) > 1.25 || xIR - xIL <= 2.0) {
    return;
  }

  const wStem = 0.5 * (wL + wR);
  const xCenter = 0.5 * (xOL + xOR);
  const rOutX = 0.5 * (xOR - xOL);
  const nxOL = xCenter - rOutX;
  const nxIL = nxOL + wStem;
  const nxOR = xCenter + rOutX;
  const nxIR = nxOR - wStem;

  const b0Span = spans[bowlIndices[0]];
  const b1Span = spans[bowlIndices[1]];
  const b0Width = Math.abs(b0Span.pts[b0Span.pts.length - 1].x - b0Span.pts[0].x);
  const b1Width = Math.abs(b1Span.pts[b1Span.pts.length - 1].x - b1Span.pts[0].x);
  const bowlIn = b0Width <= b1Width ? b0Span : b1Span;
  const bowlOut = b0Width <= b1Width ? b1Span : b0Span;

  const yInJunc = 0.5 * (bowlIn.pts[0].y + bowlIn.pts[bowlIn.pts.length - 1].y);
  const yOutJunc = 0.5 * (bowlOut.pts[0].y + bowlOut.pts[bowlOut.pts.length - 1].y);

  let yInApex = -Infinity;
  for (const p of bowlIn.pts) if (p.y > yInApex) yInApex = p.y;
  let yOutApex = -Infinity;
  for (const p of bowlOut.pts) if (p.y > yOutApex) yOutApex = p.y;

  if (yInApex <= yInJunc + 1.5 || yOutApex <= yOutJunc + 1.5 || yOutApex <= yInApex) {
    return;
  }

  const syncJunc = thinStroke || Math.abs(yInJunc - yOutJunc) <= 3.5;
  const targetInJunc = syncJunc ? 0.5 * (yInJunc + yOutJunc) : yInJunc;
  const targetOutJunc = syncJunc ? targetInJunc : yOutJunc;

  const wBowl = yOutApex - yInApex;
  let targetInApex = yInApex;
  let targetOutApex = yOutApex;
  if (thinStroke && Math.abs(wBowl - wStem) <= 1.25) {
    const yMidApex = 0.5 * (yInApex + yOutApex);
    targetInApex = yMidApex - 0.5 * wStem;
    targetOutApex = yMidApex + 0.5 * wStem;
  }

  const rescaleBowl = (
    bowl: Span,
    newLeftX: number,
    newRightX: number,
    oldJuncY: number,
    newJuncY: number,
    oldApexY: number,
    newApexY: number
  ): void => {
    const pts = bowl.pts;
    const oldStartX = pts[0].x;
    const oldEndX = pts[pts.length - 1].x;
    const newStartX = oldStartX < oldEndX ? newLeftX : newRightX;
    const newEndX = oldStartX < oldEndX ? newRightX : newLeftX;
    const oldSpanX = oldEndX - oldStartX;
    const newSpanX = newEndX - newStartX;
    const oldSpanY = Math.max(1e-6, oldApexY - oldJuncY);
    const newSpanY = Math.max(1e-6, newApexY - newJuncY);

    for (let i = 0; i < pts.length; i++) {
      const tx = Math.abs(oldSpanX) > 1e-6 ? (pts[i].x - oldStartX) / oldSpanX : 0;
      const ty = Math.max(0, (pts[i].y - oldJuncY) / oldSpanY);
      pts[i].x = newStartX + tx * newSpanX;
      pts[i].y = newJuncY + ty * newSpanY;
    }
    pts[0].x = newStartX;
    pts[0].y = newJuncY;
    pts[pts.length - 1].x = newEndX;
    pts[pts.length - 1].y = newJuncY;
  };

  rescaleBowl(bowlIn, nxIL, nxIR, yInJunc, targetInJunc, yInApex, targetInApex);
  rescaleBowl(bowlOut, nxOL, nxOR, yOutJunc, targetOutJunc, yOutApex, targetOutApex);

  const setVertStem = (idx: number, nx: number, nyJunc: number): void => {
    const pts = spans[idx].pts;
    const p0 = pts[0];
    const p1 = pts[pts.length - 1];
    p0.x = nx;
    p1.x = nx;
    if (p0.y < p1.y) {
      p1.y = nyJunc;
    } else {
      p0.y = nyJunc;
    }
  };

  setVertStem(iOL, nxOL, targetOutJunc);
  setVertStem(iIL, nxIL, targetInJunc);
  setVertStem(iIR, nxIR, targetInJunc);
  setVertStem(iOR, nxOR, targetOutJunc);

  for (const hIdx of horizIndices) {
    const prevSpan = spans[(hIdx - 1 + 8) % 8];
    const nextSpan = spans[(hIdx + 1) % 8];
    const hPts = spans[hIdx].pts;
    hPts[0].x = prevSpan.pts[prevSpan.pts.length - 1].x;
    hPts[0].y = prevSpan.pts[prevSpan.pts.length - 1].y;
    hPts[hPts.length - 1].x = nextSpan.pts[0].x;
    hPts[hPts.length - 1].y = nextSpan.pts[0].y;
  }
}

/**
 * Equalizes opposing wall stroke thickness on thin 2-cap curved ribbon glyphs
 * (such as small "S" and "C") so the stroke width stays constant from terminal to terminal.
 */
function regularizeThinRibbonThickness(spans: Span[]): void {
  if (spans.length !== 4) return;

  let iCap0 = -1;
  let iCurveA = -1;
  let iCap1 = -1;
  let iCurveB = -1;

  if (spans[0].isLine && !spans[1].isLine && spans[2].isLine && !spans[3].isLine) {
    iCap0 = 0;
    iCurveA = 1;
    iCap1 = 2;
    iCurveB = 3;
  } else if (!spans[0].isLine && spans[1].isLine && !spans[2].isLine && spans[3].isLine) {
    iCurveB = 0;
    iCap0 = 1;
    iCurveA = 2;
    iCap1 = 3;
  } else {
    return;
  }

  const lenCap0 = openChainLength(spans[iCap0].pts);
  const lenCap1 = openChainLength(spans[iCap1].pts);
  const lenA = openChainLength(spans[iCurveA].pts);
  const lenB = openChainLength(spans[iCurveB].pts);

  if (
    lenCap0 < 0.9 ||
    lenCap0 > 4.2 ||
    lenCap1 < 0.9 ||
    lenCap1 > 4.2 ||
    lenA < 12.0 ||
    lenB < 12.0 ||
    lenA / lenB < 0.65 ||
    lenA / lenB > 1.55
  ) {
    return;
  }

  let ptsA = spans[iCurveA].pts.map((p) => ({ x: p.x, y: p.y }));
  let ptsB = spans[iCurveB].pts
    .slice()
    .reverse()
    .map((p) => ({ x: p.x, y: p.y }));

  if (ptsA.length < 6 || ptsB.length < 6) return;

  const computeNormArc = (pts: TracePoint[]): Float64Array => {
    const u = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
      u[i] = u[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    const tot = u[pts.length - 1];
    if (tot > 1e-9) {
      for (let i = 1; i < pts.length; i++) u[i] /= tot;
    }
    return u;
  };

  const closestInWindow = (
    p: TracePoint,
    uP: number,
    poly: TracePoint[],
    uPoly: Float64Array,
    uWin: number
  ): { q: TracePoint; dist: number } => {
    let bestDistSq = Infinity;
    let bestQ: TracePoint = poly[0];
    for (let k = 0; k < poly.length - 1; k++) {
      const uMid = 0.5 * (uPoly[k] + uPoly[k + 1]);
      if (Math.abs(uMid - uP) > uWin && Math.abs(uPoly[k] - uP) > uWin) continue;
      const a = poly[k];
      const b = poly[k + 1];
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const l2 = vx * vx + vy * vy;
      let t = l2 > 1e-12 ? ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const qx = a.x + t * vx;
      const qy = a.y + t * vy;
      const d2 = (p.x - qx) * (p.x - qx) + (p.y - qy) * (p.y - qy);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestQ = { x: qx, y: qy };
      }
    }
    return { q: bestQ, dist: Math.sqrt(bestDistSq) };
  };

  const uWin = 0.24;
  const uA0 = computeNormArc(ptsA);
  const uB0 = computeNormArc(ptsB);
  const samples: number[] = [];

  for (let i = 1; i < ptsA.length - 1; i++) {
    if (uA0[i] < 0.1 || uA0[i] > 0.9) continue;
    const { dist } = closestInWindow(ptsA[i], uA0[i], ptsB, uB0, uWin);
    if (dist >= 1.1 && dist <= 4.2) samples.push(dist);
  }
  for (let j = 1; j < ptsB.length - 1; j++) {
    if (uB0[j] < 0.1 || uB0[j] > 0.9) continue;
    const { dist } = closestInWindow(ptsB[j], uB0[j], ptsA, uA0, uWin);
    if (dist >= 1.1 && dist <= 4.2) samples.push(dist);
  }

  if (samples.length < 6) return;
  samples.sort((a, b) => a - b);
  const wTarget = samples[samples.length >> 1];

  for (let pass = 0; pass < 3; pass++) {
    const uA = computeNormArc(ptsA);
    const uB = computeNormArc(ptsB);
    const dxA = new Float64Array(ptsA.length);
    const dyA = new Float64Array(ptsA.length);
    const dxB = new Float64Array(ptsB.length);
    const dyB = new Float64Array(ptsB.length);
    const beta = 0.72;

    for (let i = 0; i < ptsA.length; i++) {
      const { q, dist } = closestInWindow(ptsA[i], uA[i], ptsB, uB, uWin);
      if (dist < 0.8 || dist > 4.4) continue;
      const isEnd = i === 0 || i === ptsA.length - 1;
      if (isEnd && dist >= 0.92 * wTarget) continue;
      const wFactor = isEnd ? 0.5 : i === 1 || i === ptsA.length - 2 ? 0.8 : 1.0;
      const delta = Math.max(-0.38, Math.min(0.38, 0.5 * beta * wFactor * (wTarget - dist)));
      const ux = (ptsA[i].x - q.x) / dist;
      const uy = (ptsA[i].y - q.y) / dist;
      dxA[i] = ux * delta;
      dyA[i] = uy * delta;
    }

    for (let j = 0; j < ptsB.length; j++) {
      const { q, dist } = closestInWindow(ptsB[j], uB[j], ptsA, uA, uWin);
      if (dist < 0.8 || dist > 4.4) continue;
      const isEnd = j === 0 || j === ptsB.length - 1;
      if (isEnd && dist >= 0.92 * wTarget) continue;
      const wFactor = isEnd ? 0.5 : j === 1 || j === ptsB.length - 2 ? 0.8 : 1.0;
      const delta = Math.max(-0.38, Math.min(0.38, 0.5 * beta * wFactor * (wTarget - dist)));
      const ux = (ptsB[j].x - q.x) / dist;
      const uy = (ptsB[j].y - q.y) / dist;
      dxB[j] = ux * delta;
      dyB[j] = uy * delta;
    }

    for (let i = 0; i < ptsA.length; i++) {
      if (i > 0 && i < ptsA.length - 1) {
        ptsA[i].x += 0.25 * dxA[i - 1] + 0.5 * dxA[i] + 0.25 * dxA[i + 1];
        ptsA[i].y += 0.25 * dyA[i - 1] + 0.5 * dyA[i] + 0.25 * dyA[i + 1];
      } else {
        ptsA[i].x += dxA[i];
        ptsA[i].y += dyA[i];
      }
    }

    for (let j = 0; j < ptsB.length; j++) {
      if (j > 0 && j < ptsB.length - 1) {
        ptsB[j].x += 0.25 * dxB[j - 1] + 0.5 * dxB[j] + 0.25 * dxB[j + 1];
        ptsB[j].y += 0.25 * dyB[j - 1] + 0.5 * dyB[j] + 0.25 * dyB[j + 1];
      } else {
        ptsB[j].x += dxB[j];
        ptsB[j].y += dyB[j];
      }
    }
  }

  const revB = ptsB.slice().reverse();
  spans[iCurveA].pts = ptsA;
  spans[iCurveB].pts = revB;

  const cap0Pts = spans[iCap0].pts;
  cap0Pts[0] = { x: revB[revB.length - 1].x, y: revB[revB.length - 1].y };
  cap0Pts[cap0Pts.length - 1] = { x: ptsA[0].x, y: ptsA[0].y };

  const cap1Pts = spans[iCap1].pts;
  cap1Pts[0] = { x: ptsA[ptsA.length - 1].x, y: ptsA[ptsA.length - 1].y };
  cap1Pts[cap1Pts.length - 1] = { x: revB[0].x, y: revB[0].y };
}

function intersectLines(
  p1: TracePoint,
  u1: TracePoint,
  p2: TracePoint,
  u2: TracePoint
): TracePoint | null {
  const det = u1.x * u2.y - u1.y * u2.x;
  if (Math.abs(det) < 1e-6) return null;
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const t = (dx * u2.y - dy * u2.x) / det;
  return { x: p1.x + t * u1.x, y: p1.y + t * u1.y };
}

/**
 * Reconstructs sharp corners or flat truncated caps (such as the flat top apex of "A"
 * or pointed apexes of "M", "V", "N") when two straight legs are connected by a short
 * raster-blurred transition arc that fell below single-point corner detection.
 */
function restoreRoundedStraightJunctions(spans: Span[], lineTol: number): Span[] {
  const out: Span[] = [];
  const tol = lineTol * 1.1;

  for (const sp of spans) {
    if (sp.isLine || sp.pts.length < 6) {
      out.push(sp);
      continue;
    }

    const d = sp.pts;
    const m = d.length;

    let k1 = 0;
    for (let k = 2; k <= m - 3; k++) {
      const len = Math.hypot(d[k].x - d[0].x, d[k].y - d[0].y);
      if (len < 3.0) continue;
      let maxDev = 0;
      for (let i = 1; i < k; i++) {
        const dv = perpDistance(d[i], d[0], d[k]);
        if (dv > maxDev) maxDev = dv;
      }
      if (maxDev <= tol) {
        k1 = k;
      } else if (k1 > 0) {
        break;
      }
    }

    let k2 = m - 1;
    for (let k = m - 3; k >= Math.max(2, k1); k--) {
      const len = Math.hypot(d[m - 1].x - d[k].x, d[m - 1].y - d[k].y);
      if (len < 3.0) continue;
      let maxDev = 0;
      for (let i = k + 1; i < m - 1; i++) {
        const dv = perpDistance(d[i], d[k], d[m - 1]);
        if (dv > maxDev) maxDev = dv;
      }
      if (maxDev <= tol) {
        k2 = k;
      } else if (k2 < m - 1) {
        break;
      }
    }

    if (k1 === 0 || k2 === m - 1 || k2 < k1) {
      out.push(sp);
      continue;
    }

    const len1 = Math.hypot(d[k1].x - d[0].x, d[k1].y - d[0].y);
    const len2 = Math.hypot(d[m - 1].x - d[k2].x, d[m - 1].y - d[k2].y);
    let gapArc = 0;
    for (let i = k1; i < k2; i++) {
      gapArc += Math.hypot(d[i + 1].x - d[i].x, d[i + 1].y - d[i].y);
    }

    if (gapArc > 12.5 || gapArc > 0.52 * (len1 + len2)) {
      out.push(sp);
      continue;
    }

    const u1 = normalize(d[k1].x - d[0].x, d[k1].y - d[0].y);
    const u2 = normalize(d[m - 1].x - d[k2].x, d[m - 1].y - d[k2].y);
    const det = u1.x * u2.y - u1.y * u2.x;
    const dot = u1.x * u2.x + u1.y * u2.y;

    // Require genuine corner turn (38..156 deg), never a 180 deg U-bowl
    if (Math.abs(det) < 0.38 || dot > 0.78) {
      out.push(sp);
      continue;
    }

    const rhsX = d[k2].x - d[k1].x;
    const rhsY = d[k2].y - d[k1].y;
    const t1 = (rhsX * u2.y - rhsY * u2.x) / det;
    const t2 = (u1.x * rhsY - u1.y * rhsX) / det;

    if (t1 < -0.25 || t2 < -0.25 || t1 > 14 || t2 > 14) {
      out.push(sp);
      continue;
    }

    const pInt = { x: d[k1].x + t1 * u1.x, y: d[k1].y + t1 * u1.y };
    const b = normalize(u1.x - u2.x, u1.y - u2.y);

    let pApex = d[k1];
    let bestProj = -Infinity;
    for (let i = k1; i <= k2; i++) {
      const proj = d[i].x * b.x + d[i].y * b.y;
      if (proj > bestProj) {
        bestProj = proj;
        pApex = d[i];
      }
    }

    const hTrunc = (pInt.x - pApex.x) * b.x + (pInt.y - pApex.y) * b.y;

    if (dot < -0.15 && hTrunc > 1.35 && hTrunc <= 7.5) {
      const pCap = { x: pApex.x + 0.2 * b.x, y: pApex.y + 0.2 * b.y };
      let tCap = { x: -b.y, y: b.x };
      if (Math.abs(tCap.y) <= 0.18) {
        tCap = { x: 1, y: 0 };
      } else if (Math.abs(tCap.x) <= 0.18) {
        tCap = { x: 0, y: 1 };
      }
      const c1 = intersectLines(d[0], u1, pCap, tCap);
      const c2 = intersectLines(d[m - 1], u2, pCap, tCap);
      const capWidth = c1 && c2 ? Math.hypot(c2.x - c1.x, c2.y - c1.y) : 0;
      if (c1 && c2 && capWidth >= 2.15) {
        out.push({
          pts: [d[0], c1],
          atCorner: sp.atCorner,
          tStart: null,
          tEnd: null,
          isLine: true,
        });
        out.push({
          pts: [c1, c2],
          atCorner: true,
          tStart: null,
          tEnd: null,
          isLine: true,
        });
        out.push({
          pts: [c2, d[m - 1]],
          atCorner: true,
          tStart: null,
          tEnd: null,
          isLine: true,
        });
        continue;
      }
    }

    if (hTrunc >= -0.25 && hTrunc <= 2.35) {
      out.push({
        pts: [d[0], pInt],
        atCorner: sp.atCorner,
        tStart: null,
        tEnd: null,
        isLine: true,
      });
      out.push({
        pts: [pInt, d[m - 1]],
        atCorner: true,
        tStart: null,
        tEnd: null,
        isLine: true,
      });
      continue;
    }

    out.push(sp);
  }

  return out;
}

// ---------- Loop fitting ----------

export interface FittedSegment {
  type: 'L' | 'C';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x: number;
  y: number;
  startsAtCorner: boolean;
}

export interface FittedLoop {
  startX: number;
  startY: number;
  segments: FittedSegment[];
  linesCount: number;
  curvesCount: number;
  cornersCount: number;
}

export interface LoopFitOptions {
  tolerance: number;
  lineTolerance: number;
  regularizeStraightEdges?: boolean;
  cornerAngleDeg: number;
  smoothPasses: number;
  polygonMode: boolean;
  cornerNoiseScale?: number;
  preserveRoundedShoulders?: boolean;
}

/** Fit four lines to a validated flat panel without fitting individual raster steps. */
export function fitStraightPanel(points: TracePoint[]): FittedLoop | null {
  if (points.length < 40 || points.length > 4000) return null;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x); right = Math.max(right, p.x);
    top = Math.min(top, p.y); bottom = Math.max(bottom, p.y);
  }
  const w = right - left, h = bottom - top;
  if (h < 10 || w < h * 2) return null;
  const level = (y: number): number | null => {
    const near = points.filter(p => p.x > left + w * 0.18 && p.x < right - w * 0.18 &&
      Math.abs(p.y - y) < Math.max(2.5, h * 0.04));
    if (near.length < w * 0.26) return null;
    const values = near.map(p => p.y).sort((a, b) => a - b);
    const center = values[values.length >> 1];
    return values[Math.floor(values.length * 0.95)] - values[Math.floor(values.length * 0.05)] < 1.3
      ? center : null;
  };
  const topEdge = level(top), bottomEdge = level(bottom);
  if (topEdge === null || bottomEdge === null) return null;

  const fitSide = (isLeft: boolean): { xAt: (y: number) => number } | null => {
    const mid = (left + right) / 2;
    const samples = points.filter(p => p.y > top + h * 0.1 && p.y < bottom - h * 0.1 &&
      (isLeft ? p.x < mid : p.x > mid));
    if (samples.length < h * 0.6) return null;
    let mx = 0, my = 0;
    for (const p of samples) { mx += p.x; my += p.y; }
    mx /= samples.length; my /= samples.length;
    let xy = 0, yy = 0;
    for (const p of samples) {
      xy += (p.x - mx) * (p.y - my);
      yy += (p.y - my) ** 2;
    }
    if (yy < 1) return null;
    const slope = Math.abs(xy / yy) < 0.014 ? 0 : xy / yy;
    if (Math.abs(slope) > 0.9) return null;
    const xAt = (y: number) => mx + slope * (y - my);
    const residuals = samples.map(p => Math.abs(p.x - xAt(p.y))).sort((a, b) => a - b);
    if (residuals[Math.floor(residuals.length * 0.92)] > 1.15 ||
        residuals[residuals.length - 1] > 3.1) return null;
    if (Math.min(xAt(topEdge), xAt(bottomEdge)) < left - 3 ||
        Math.max(xAt(topEdge), xAt(bottomEdge)) > right + 3) return null;
    return { xAt };
  };
  const a = fitSide(true), b = fitSide(false);
  if (!a || !b) return null;
  const vertices = [
    { x: a.xAt(topEdge), y: topEdge }, { x: b.xAt(topEdge), y: topEdge },
    { x: b.xAt(bottomEdge), y: bottomEdge }, { x: a.xAt(bottomEdge), y: bottomEdge },
  ];
  if (polygonArea(points) < 0) vertices.reverse();
  const segments = vertices.map((_, i): FittedSegment => ({
    type: 'L', ...vertices[(i + 1) % 4], x1: 0, y1: 0, x2: 0, y2: 0, startsAtCorner: true,
  }));
  return { startX: vertices[0].x, startY: vertices[0].y, segments, linesCount: 4, curvesCount: 0, cornersCount: 4 };
}
/** Fit a shallow arch with two near-horizontal end caps and two curved rails. */
export function fitCappedArch(points: TracePoint[], outline: FittedLoop, tolerance: number): FittedLoop | null {
  if (points.length < 70 || points.length > 650) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const width = x1 - x0, height = y1 - y0;
  if (width < 32 || height < 7 || width < 2.5 * height || width > 8 * height) return null;
  const caps: Array<{ first: number; last: number; start: TracePoint; end: TracePoint }> = [];
  const n = points.length;
  const nearest = (point: TracePoint): number => {
    let found = -1, best = 2.1 ** 2;
    for (let i = 0; i < n; i++) {
      const distance = (point.x - points[i].x) ** 2 + (point.y - points[i].y) ** 2;
      if (distance < best) { found = i; best = distance; }
    }
    return found;
  };
  let previous: TracePoint = { x: outline.startX, y: outline.startY };
  for (const segment of outline.segments) {
    if (segment.type === 'L' && Math.abs(segment.y - previous.y) <= 0.6 &&
        Math.min(segment.y, previous.y) > y1 - 2.1 &&
        Math.abs(segment.x - previous.x) >= width * 0.085) {
      const first = nearest(previous), last = nearest(segment);
      if (first < 0 || last < 0 || first === last) return null;
      caps.push({ first, last, start: previous, end: segment });
    }
    previous = segment;
  }
  if (caps.length !== 2) return null;
  const midX = (x0 + x1) / 2;
  if (caps.some(({ first, last }) => (points[first].x - midX) * (points[last].x - midX) <= 0) ||
      (points[caps[0].first].x - midX) * (points[caps[1].first].x - midX) >= 0) return null;

  const segments: FittedSegment[] = [];
  for (let j = 0; j < 2; j++) {
    const { last, end: capEnd } = caps[j];
    segments.push({ type: 'L', ...capEnd, x1: 0, y1: 0, x2: 0, y2: 0, startsAtCorner: true });
    const end = caps[1 - j].first;
    const source = [capEnd];
    for (let i = (last + 1) % n; i !== end; i = (i + 1) % n) source.push(points[i]);
    source.push(caps[1 - j].start);
    const start = source[0], finish = source[source.length - 1];
    const direction = Math.sign(finish.x - start.x);
    if (Math.abs(finish.x - start.x) < width * 0.55 ||
        source.some((p, i) => i > 0 && (p.x - source[i - 1].x) * direction < -1.6)) return null;
    if ((start.y + finish.y) / 2 - Math.min(...source.map(p => p.y)) < height * 0.45) return null;
    // Average only within a rail. The two cap junctions stay in place.
    const samples = source.map((p, i) => {
      if (i === 0 || i === source.length - 1) return p;
      const a = source[Math.max(0, i - 2)], b = source[Math.min(source.length - 1, i + 2)];
      return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
    });
    const length = openChainLength(samples);
    const a = openChainPointAtArc(samples, 3.8);
    const b = openChainPointAtArc(samples, length - 3.8);
    let curves = fitArchRail(samples, source);
    if (!curves) {
      curves = [];
      fitCubicRec(samples, 0, samples.length - 1, normalize(a.x - start.x, a.y - start.y),
        normalize(b.x - finish.x, b.y - finish.y), tolerance ** 2, curves, 0);
    }
    if (curves.length === 0 || curves.length > 3) return null;
    for (let i = 0; i < curves.length; i++) {
      const c = curves[i];
      segments.push({ type: 'C', ...c.p3, x1: c.c1.x, y1: c.c1.y, x2: c.c2.x, y2: c.c2.y, startsAtCorner: i === 0 });
    }
  }
  const start = caps[0].start;
  return { startX: start.x, startY: start.y, segments, linesCount: 2, curvesCount: segments.length - 2, cornersCount: 4 };
}

/** Fit a smooth single-crown rail and check its deviation against unsmoothed samples. */
function fitArchRail(samples: TracePoint[], raw: TracePoint[]): Bez[] | null {
  const start = samples[0], end = samples[samples.length - 1];
  const dx = end.x - start.x, dy = end.y - start.y;
  const rows = Array.from({ length: 3 }, () => new Float64Array(4));
  for (const p of samples) {
    const t = Math.max(0, Math.min(1, (p.x - start.x) / dx));
    const v = t * (1 - t), basis = [v, v * t, v * t * t];
    const y = p.y - start.y - t * dy;
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) rows[i][j] += basis[i] * basis[j];
      rows[i][3] += basis[i] * y;
    }
  }
  for (let i = 0; i < 3; i++) {
    const pivot = rows[i][i];
    if (Math.abs(pivot) < 1e-7) return null;
    for (let j = i; j < 4; j++) rows[i][j] /= pivot;
    for (let k = 0; k < 3; k++) {
      if (k === i) continue;
      const factor = rows[k][i];
      for (let j = i; j < 4; j++) rows[k][j] -= factor * rows[i][j];
    }
  }
  const [a, b, c] = rows.map(row => row[3]);
  const point = (t: number): TracePoint => ({
    x: start.x + t * dx,
    y: start.y + t * dy + t * (1 - t) * (a + t * (b + t * c)),
  });
  const slope = (t: number): number => dy + (1 - 2 * t) * (a + t * (b + t * c)) +
    t * (1 - t) * (b + 2 * t * c);
  // A rail should have one crown and no reversal in signed curvature.
  if (slope(0) >= 0 || slope(1) <= 0) return null;
  for (let i = 0; i < 8; i++) if (slope(i / 8) > slope((i + 1) / 8)) return null;
  const curves = [0, 0.5].map(t => {
    const p0 = point(t), p3 = point(t + 0.5);
    return { p0, p3, c1: { x: p0.x + dx / 6, y: p0.y + slope(t) / 6 },
      c2: { x: p3.x - dx / 6, y: p3.y - slope(t + 0.5) / 6 } };
  });
  let error = 0, outliers = 0;
  for (const p of raw) {
    const t = Math.max(0, Math.min(1, (p.x - start.x) / dx));
    const side = t < 0.5 ? 0 : 1;
    const deviation = Math.abs(bezPoint(curves[side], t * 2 - side).y - p.y);
    if (deviation > 2.5) return null;
    if (deviation > 1.2) outliers++;
    error += deviation;
  }
  return error / raw.length <= 0.58 && outliers <= raw.length * 0.07 ? curves : null;
}

/** Replace redundant runs with one line or cubic while holding their endpoints fixed. */
export function simplifyFittedSegments(loop: FittedLoop, raw: TracePoint[], tolerance: number, preserveThinEdges = false): FittedLoop {
  const { segments } = loop;
  if (segments.length < 4) return loop;
  const cumulative = buildCumulative(raw);
  const thin = isThinStrokeLoop(raw, cumulative[raw.length]);
  if (thin && !preserveThinEdges) return loop;
  const endpoints: TracePoint[] = [{ x: loop.startX, y: loop.startY }, ...segments];
  const covers = segments.map((segment, i) => {
    const a = endpoints[i], b = segment;
    const bez: Bez = { p0: a, c1: { x: b.x1, y: b.y1 }, c2: { x: b.x2, y: b.y2 }, p3: b };
    const estimate = segment.type === 'L'
      ? Math.hypot(b.x - a.x, b.y - a.y)
      : Math.hypot(bez.c1.x - a.x, bez.c1.y - a.y) +
        Math.hypot(bez.c2.x - bez.c1.x, bez.c2.y - bez.c1.y) +
        Math.hypot(b.x - bez.c2.x, b.y - bez.c2.y);
    const steps = Math.max(3, Math.ceil(estimate / 1.2));
    return Array.from({ length: steps }, (_, j) => {
      const t = (j + 1) / steps;
      return segment.type === 'L' ? { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t } : bezPoint(bez, t);
    });
  });
  const joined: FittedSegment[] = [];
  for (let i = 0; i < segments.length;) {
    const samples = [endpoints[i], ...covers[i]];
    let best = segments[i], lastAccepted = i;
    let acrossShortTurn = false;
    for (let end = i + 1; end < Math.min(i + 6, segments.length); end++) {
      const joint = endpoints[end];
      const prev = samples[Math.max(0, samples.length - 3)];
      const after = covers[end][1];
      const u = normalize(joint.x - prev.x, joint.y - prev.y);
      const v = normalize(after.x - joint.x, after.y - joint.y);
      // Fitted tiny edges sometimes mark raster steps as corners. Preserve a
      // well-supported turn and let the bounded fit decide on shallower joins.
      if (u.x * v.x + u.y * v.y < 0.7) {
        const previousLength = Math.hypot(joint.x - endpoints[end - 1].x, joint.y - endpoints[end - 1].y);
        const nextLength = Math.hypot(segments[end].x - joint.x, segments[end].y - joint.y);
        if (!preserveThinEdges || Math.min(previousLength, nextLength) > 1.8) break;
        acrossShortTurn = true;
      }
      samples.push(...covers[end]);
      const a = samples[0], b = endpoints[end + 1];
      const chord = Math.hypot(b.x - a.x, b.y - a.y);
      if (chord < 4 || chord > 96) continue;
      const candidate: FittedSegment = { ...segments[end], startsAtCorner: segments[i].startsAtCorner };
      const dx = b.x - a.x, dy = b.y - a.y;
      if (samples.every(p => {
        const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (chord * chord);
        return t >= -0.01 && t <= 1.01 && perpDistance(p, a, b) <= tolerance * (acrossShortTurn ? 1 : 0.72);
      })) {
        best = { ...candidate, type: 'L', x1: 0, y1: 0, x2: 0, y2: 0 };
        lastAccepted = end;
        continue;
      }
      if (thin || acrossShortTurn) continue;
      const first = segments[i], last = segments[end];
      const startArm = first.type === 'C' ? { x: first.x1, y: first.y1 } : samples[1];
      const endArm = last.type === 'C' ? { x: last.x2, y: last.y2 } : samples[samples.length - 2];
      const fitted: Bez[] = [];
      fitCubicRec(samples, 0, samples.length - 1, normalize(startArm.x - a.x, startArm.y - a.y),
        normalize(endArm.x - b.x, endArm.y - b.y), tolerance ** 2, fitted, 0);
      if (fitted.length !== 1) continue;
      const [curve] = fitted;
      best = { ...candidate, type: 'C', x1: curve.c1.x, y1: curve.c1.y, x2: curve.c2.x, y2: curve.c2.y };
      lastAccepted = end;
    }
    joined.push(best);
    i = lastAccepted + 1;
  }
  if (joined.length === segments.length) return loop;
  const lines = joined.filter(segment => segment.type === 'L').length;
  return { ...loop, segments: joined, linesCount: lines, curvesCount: joined.length - lines,
    cornersCount: joined.filter(segment => segment.startsAtCorner).length };
}

/** Recover a curved shoulder when a fitted straight segment missed coherent source curvature. */
function restoreRoundedShoulders(raw: TracePoint[], loop: FittedLoop): FittedLoop {
  const nearest = (x: number, y: number) => {
    let best = -1, distance = 1.6 ** 2;
    for (let i = 0; i < raw.length; i++) {
      const d = (raw[i].x - x) ** 2 + (raw[i].y - y) ** 2;
      if (d < distance) { best = i; distance = d; }
    }
    return best;
  };
  const fitShoulder = (start: TracePoint, end: TracePoint, horizontalEnd = false): Bez | null => {
    const dx = end.x - start.x, dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    if (len < 5 || len > 28) return null;
    const first = nearest(start.x, start.y), last = nearest(end.x, end.y);
    if (first < 0 || last < 0) return null;
    const count = (last - first + raw.length) % raw.length;
    if (count < 6 || count > len * 2.35) return null;
    const samples = [start];
    let peak = 0, positive = 0, negative = 0;
    for (let j = 1; j < count; j++) {
      const p = raw[(first + j) % raw.length];
      samples.push(p);
      const normal = ((p.x - start.x) * dy - (p.y - start.y) * dx) / len;
      if (normal > 0.24) positive++;
      if (normal < -0.24) negative++;
      peak = Math.max(peak, Math.abs(normal));
    }
    if (peak < 0.42 || peak > len * 0.23 || Math.max(positive, negative) < (count - 1) * 0.55 ||
      Math.min(positive, negative) > 1) return null;
    samples.push(end);
    const a = openChainPointAtArc(samples, Math.min(2.8, len * 0.32));
    const length = openChainLength(samples);
    const b = openChainPointAtArc(samples, length - Math.min(2.8, len * 0.32));
    const fitted: Bez[] = [];
    if (horizontalEnd && Math.abs(b.y - end.y) > 0.6) return null;
    const endTangent = horizontalEnd
      ? { x: Math.sign(b.x - end.x), y: 0 }
      : normalize(b.x - end.x, b.y - end.y);
    const startTangent = horizontalEnd
      ? (() => {
          const near = openChainPointAtArc(samples, 1.5);
          const far = openChainPointAtArc(samples, 4.2);
          return normalize(far.x - near.x, far.y - near.y);
        })()
      : normalize(a.x - start.x, a.y - start.y);
    fitCubicRec(samples, 0, samples.length - 1, startTangent,
      endTangent, (horizontalEnd ? 0.8 : 0.53) ** 2, fitted, 0);
    return fitted.length === 1 ? fitted[0] : null;
  };
  let start: TracePoint = { x: loop.startX, y: loop.startY };
  const segments: FittedSegment[] = [];
  for (let i = 0; i < loop.segments.length; i++) {
    const segment = loop.segments[i], next = loop.segments[i + 1];
    let curve: Bez | null = null;
    if (segment.type === 'L') {
      if (next?.type === 'L' && Math.hypot(next.x - segment.x, next.y - segment.y) <= 16) {
        curve = fitShoulder(start, next);
        if (curve) i++;
      }
      curve ??= fitShoulder(start, segment);
      if (!curve && next?.type === 'L' && Math.abs(next.y - segment.y) < 0.1 &&
          Math.abs(next.x - segment.x) > 12) {
        const direction = Math.sign(next.x - segment.x);
        const stemLength = Math.abs(next.x - segment.x);
        for (const distance of [2, 4, 6, 8, 10]) {
          if (distance > stemLength * 0.36) break;
          curve = fitShoulder(start, { x: segment.x + direction * distance, y: segment.y }, true);
          if (curve) break;
        }
      }
    }
    const restored: FittedSegment = curve ? {
      ...segment, type: 'C', x: curve.p3.x, y: curve.p3.y,
      x1: curve.c1.x, y1: curve.c1.y, x2: curve.c2.x, y2: curve.c2.y,
    } : segment;
    segments.push(restored);
    start = restored;
  }
  const linesCount = segments.filter(s => s.type === 'L').length;
  return { ...loop, segments, linesCount, curvesCount: segments.length - linesCount,
    cornersCount: segments.filter(s => s.startsAtCorner).length };
}

/** Fit a straight-sided cutout or chevron when lines explain the entire outline. */
export function fitStraightCutout(points: TracePoint[], chevron = false): FittedLoop | null {
  if (points.length < 24 || points.length > 480) return null;
  const raw = [...points, points[0]];
  let opposite = 1;
  for (let i = 2; i < points.length; i++) {
    if (Math.hypot(raw[i].x - raw[0].x, raw[i].y - raw[0].y) >
        Math.hypot(raw[opposite].x - raw[0].x, raw[opposite].y - raw[0].y)) opposite = i;
  }
  const keep = new Uint8Array(raw.length);
  keep[0] = keep[opposite] = keep[raw.length - 1] = 1;
  const tolerance = chevron ? 2.05 : 0.82;
  rdp(raw, 0, opposite, tolerance, keep);
  rdp(raw, opposite, raw.length - 1, tolerance, keep);
  const corners = points.filter((_, i) => keep[i]);
  if (corners.length < 4 || corners.length > 13) return null;

  // The contour's arbitrary start can lie in the middle of a long straight side.
  const first = corners[0], last = corners[corners.length - 1];
  if (corners.length > 4 && perpDistance(first, last, corners[1]) < (chevron ? 0.85 : 0.4) &&
      (first.x - last.x) * (corners[1].x - first.x) +
      (first.y - last.y) * (corners[1].y - first.y) > 0) corners.shift();
  if (chevron && corners.length !== 7) return null;
  let longSides = 0, distinctCorners = 0, length = 0, straightLength = 0;
  const edges: TracePoint[] = [];
  let positiveTurns = 0, negativeTurns = 0;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[(i + corners.length - 1) % corners.length];
    const b = corners[i], c = corners[(i + 1) % corners.length];
    const ux = b.x - a.x, uy = b.y - a.y;
    const vx = c.x - b.x, vy = c.y - b.y;
    const side = Math.hypot(vx, vy);
    if (side < 2.3) return null;
    edges.push({ x: vx, y: vy });
    if (ux * vy - uy * vx > 0) positiveTurns++;
    else negativeTurns++;
    length += side;
    if (side >= 6) { longSides++; straightLength += side; }
    if ((ux * vx + uy * vy) / (Math.hypot(ux, uy) * side) < 0.73) distinctCorners++;
  }
  if (longSides < 4 || distinctCorners < 4 || straightLength < length * 0.76) return null;
  let shortCaps: boolean[] = [];
  if (chevron) {
    if (Math.min(positiveTurns, negativeTurns) !== 1) return null;
    shortCaps = edges.map(edge => Math.hypot(edge.x, edge.y) < length * 0.105);
    if (shortCaps.filter(Boolean).length !== 3 || shortCaps.some((value, i) => value && shortCaps[(i + 1) % 7])) return null;
    const caps = edges.filter((_, i) => shortCaps[i]).map(p => normalize(p.x, p.y));
    if (caps.some(cap => Math.abs(cap.x * caps[0].x + cap.y * caps[0].y) < 0.94)) return null;
    const legs = edges.filter((_, i) => !shortCaps[i]).map(p => normalize(p.x, p.y));
    const parallel = (a: TracePoint, b: TracePoint) => Math.abs(a.x * b.x + a.y * b.y) >= 0.97;
    if (!legs.every((leg, i) => legs.some((other, j) => j !== i && parallel(leg, other)))) return null;
  }

  // Round glyphs can also have a low polyline error at small sizes. Reject
  // candidates with systematic bowing away from the middle of their sides.
  const indices = corners.map(p => points.indexOf(p));
  for (let i = 0; !chevron && i < corners.length; i++) {
    const a = corners[i], b = corners[(i + 1) % corners.length];
    const count = (indices[(i + 1) % corners.length] - indices[i] + points.length) % points.length;
    let signedSum = 0, samples = 0;
    const dx = b.x - a.x, dy = b.y - a.y, chord = Math.hypot(dx, dy);
    for (let j = Math.ceil(count * 0.2); j <= Math.floor(count * 0.8); j++) {
      const p = points[(indices[i] + j) % points.length];
      signedSum += ((p.x - a.x) * dy - (p.y - a.y) * dx) / chord;
      samples++;
    }
    if (samples >= 3 && Math.abs(signedSum / samples) > 0.45) return null;
  }
  const vertices = corners.map(p => ({ ...p }));
  if (chevron) {
    const caps = edges.filter((_, i) => shortCaps[i]).map(p => normalize(p.x, p.y));
    const axis = (['x', 'y'] as const).find(key => caps.every(cap => Math.abs(cap[key]) >= 0.96));
    if (axis) {
      const lateral = axis === 'x' ? 'y' : 'x';
      for (let i = 0; i < vertices.length; i++) {
        if (!shortCaps[i]) continue;
        const a = vertices[i], b = vertices[(i + 1) % vertices.length];
        a[lateral] = b[lateral] = (a[lateral] + b[lateral]) / 2;
      }
    }
  }
  const segments = vertices.map((_, i): FittedSegment => ({
    type: 'L', ...vertices[(i + 1) % vertices.length], x1: 0, y1: 0, x2: 0, y2: 0, startsAtCorner: true,
  }));
  return {
    startX: vertices[0].x, startY: vertices[0].y, segments,
    linesCount: segments.length, curvesCount: 0, cornersCount: segments.length,
  };
}

/**
 * Converts one closed sub-pixel outline into exact lines + least-squares cubic Beziers.
 */
export function fitTracedLoop(raw: TracePoint[], opts: LoopFitOptions): FittedLoop | null {
  const n = raw.length;
  if (n < 3) return null;

  const rawCum = buildCumulative(raw);
  const per = rawCum[n];
  const thinStroke = isThinStrokeLoop(raw, per);
  const corners = detectCorners(raw, rawCum, opts.cornerAngleDeg, opts.cornerNoiseScale ?? 1);

  let spans: Span[] = [];

  if (corners.length === 0) {
    const pts =
      opts.smoothPasses > 0 ? taubinClosed(raw, opts.smoothPasses) : raw.map((p) => ({ x: p.x, y: p.y }));
    const cum = buildCumulative(pts);

    let i1 = 1;
    let best = -1;
    for (let i = 1; i < n; i++) {
      const dsq = (pts[i].x - pts[0].x) ** 2 + (pts[i].y - pts[0].y) ** 2;
      if (dsq > best) {
        best = dsq;
        i1 = i;
      }
    }
    const centralTangent = (i: number): TracePoint => {
      const a = pointAtArc(pts, cum, cum[i] - 1.2);
      const b = pointAtArc(pts, cum, cum[i] + 1.2);
      return normalize(b.x - a.x, b.y - a.y);
    };
    const t0 = centralTangent(0);
    const t1 = centralTangent(i1);
    const s1 = pts.slice(0, i1 + 1);
    const s2 = [...pts.slice(i1), pts[0]];
    spans.push({ pts: s1, atCorner: false, tStart: t0, tEnd: { x: -t1.x, y: -t1.y }, isLine: false });
    spans.push({ pts: s2, atCorner: false, tStart: t1, tEnd: { x: -t0.x, y: -t0.y }, isLine: false });
  } else {
    const pts = raw.map((p) => ({ x: p.x, y: p.y }));
    const cc = corners.length;
    for (let j = 0; j < cc; j++) {
      const a = corners[j];
      const b = cc === 1 ? a + n : corners[(j + 1) % cc] + (corners[(j + 1) % cc] <= a ? n : 0);
      const spanPts: TracePoint[] = [];
      for (let k = a; k <= b; k++) spanPts.push({ x: pts[k % n].x, y: pts[k % n].y });
      spans.push({ pts: spanPts, atCorner: true, tStart: null, tEnd: null, isLine: false });
    }

    // Restore sharp corner intersections and trim anti-aliasing corner bevels
    sharpenCornerSpans(spans);

    // Classify straight spans between corners
    const classifyLines = (): void => {
      for (const sp of spans) {
        if (sp.isLine) continue;
        const p0 = sp.pts[0];
        const p1 = sp.pts[sp.pts.length - 1];
        const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        let maxDev = 0;
        let signedSum = 0;
        let outliers = 0;
        const dx = p1.x - p0.x, dy = p1.y - p0.y;
        for (let k = 1; k < sp.pts.length - 1; k++) {
          const dv = perpDistance(sp.pts[k], p0, p1);
          if (dv > maxDev) maxDev = dv;
          if (opts.regularizeStraightEdges && len >= 8) {
            const point = sp.pts[k];
            signedSum += ((point.x - p0.x) * dy - (point.y - p0.y) * dx) / len;
            if (dv > opts.lineTolerance) outliers++;
          }
        }
        const effTol =
          thinStroke && len <= 3.8
            ? Math.max(opts.lineTolerance * 1.9, 0.44)
            : thinStroke && sp.atCorner && sp.tStart === null && sp.tEnd === null && len <= 24
              ? Math.max(opts.lineTolerance * 1.38, 0.4)
              : opts.lineTolerance;
        const samples = sp.pts.length - 2;
        const nearStraight = opts.regularizeStraightEdges && len >= 8 && samples >= 8 &&
          maxDev <= effTol * 2.6 && outliers <= samples * 0.23 &&
          Math.abs(signedSum) <= samples * effTol * 0.38;
        sp.isLine = sp.pts.length <= 2 || (len >= 0.55 && maxDev <= effTol) || nearStraight === true;
      }
    };

    classifyLines();

    // Predict and reconstruct narrow stroke terminals & missing cap corners on small letters
    if (thinStroke) {
      spans = predictSmallGlyphTerminals(spans);
      classifyLines();
    }

    // Reconstruct sharp corners or flat truncated caps between straight legs (e.g. top & feet of A, M, V)
    spans = restoreRoundedStraightJunctions(spans, opts.lineTolerance);

    // Decompose corner-anchored H/V straight stems from tangent curved bowls (e.g. U, R)
    spans = splitCornerAnchoredStraightRuns(spans, opts.lineTolerance);

    // Second pass in case stem decomposition exposed a straight-leg junction
    spans = restoreRoundedStraightJunctions(spans, opts.lineTolerance);

    if (thinStroke) {
      classifyLines();
      // Collapse 2-step pixel-staircase terminal caps (two consecutive short lines <= 2.35px
      // between two long curved stroke walls, such as the bottom-left terminal of small "S")
      if (spans.length >= 4) {
        for (let pass = 0; pass < 2; pass++) {
          let merged = false;
          const m = spans.length;
          if (m < 4) break;
          for (let j = 0; j < m; j++) {
            const s1 = spans[j];
            const s2 = spans[(j + 1) % m];
            const sPrev = spans[(j - 1 + m) % m];
            const sNext = spans[(j + 2) % m];
            if (!s1.isLine || !s2.isLine || sPrev.isLine || sNext.isLine) continue;
            const p0 = s1.pts[0];
            const pMid = s1.pts[s1.pts.length - 1];
            const p1 = s2.pts[s2.pts.length - 1];
            const len1 = Math.hypot(pMid.x - p0.x, pMid.y - p0.y);
            const len2 = Math.hypot(p1.x - pMid.x, p1.y - pMid.y);
            const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y);
            if (len1 <= 2.35 && len2 <= 2.35 && chord >= 1.2 && chord <= 3.35) {
              s1.pts = [
                { x: p0.x, y: p0.y },
                { x: p1.x, y: p1.y },
              ];
              s1.atCorner = true;
              s1.isLine = true;
              sNext.atCorner = true;
              spans.splice((j + 1) % m, 1);
              merged = true;
              break;
            }
          }
          if (!merged) break;
        }
      }
    }

    // Collapse tiny double-corner bevels (<= 1.68px) between two non-parallel long straight lines
    // (such as the right inner V-crotch of small "M" or the outer bottom-left corner of "A")
    if (spans.length >= 4) {
      for (let pass = 0; pass < 2; pass++) {
        let collapsed = false;
        const m = spans.length;
        for (let j = 0; j < m; j++) {
          const sp = spans[j];
          if (!sp.isLine) continue;
          const b0 = sp.pts[0];
          const b1 = sp.pts[sp.pts.length - 1];
          const lenBevel = Math.hypot(b1.x - b0.x, b1.y - b0.y);
          if (lenBevel > 1.68) continue;

          const prevIdx = (j - 1 + m) % m;
          const nextIdx = (j + 1) % m;
          const prev = spans[prevIdx];
          const next = spans[nextIdx];
          if (!prev.isLine || !next.isLine) continue;

          const pPrev0 = prev.pts[0];
          const pPrev1 = prev.pts[prev.pts.length - 1];
          const pNext0 = next.pts[0];
          const pNext1 = next.pts[next.pts.length - 1];
          const lenPrev = Math.hypot(pPrev1.x - pPrev0.x, pPrev1.y - pPrev0.y);
          const lenNext = Math.hypot(pNext1.x - pNext0.x, pNext1.y - pNext0.y);
          if (lenPrev < 5.5 || lenNext < 5.5) continue;

          const uPrev = normalize(pPrev1.x - pPrev0.x, pPrev1.y - pPrev0.y);
          const uNext = normalize(pNext1.x - pNext0.x, pNext1.y - pNext0.y);
          const det = uPrev.x * uNext.y - uPrev.y * uNext.x;
          if (Math.abs(det) < 0.35) continue;

          const cInt = intersectLines(pPrev0, uPrev, pNext1, uNext);
          if (!cInt) continue;
          if (
            Math.hypot(cInt.x - pPrev1.x, cInt.y - pPrev1.y) <= 3.2 &&
            Math.hypot(cInt.x - pNext0.x, cInt.y - pNext0.y) <= 3.2
          ) {
            prev.pts[prev.pts.length - 1] = { x: cInt.x, y: cInt.y };
            next.pts[0] = { x: cInt.x, y: cInt.y };
            next.atCorner = true;
            spans.splice(j, 1);
            collapsed = true;
            break;
          }
        }
        if (!collapsed) break;
      }
    }

    // Snap near-horizontal / near-vertical lines ("todo derecho"), including short stem caps
    const mSpans = spans.length;
    const snapTanLong = Math.tan(((thinStroke ? 3.2 : 2.6) * Math.PI) / 180);
    const snapTanShort = Math.tan(((thinStroke ? 18.0 : 12.0) * Math.PI) / 180);

    const propagateEndpoint = (spanIdx: number, atEnd: boolean, nx: number, ny: number): void => {
      const target = spans[spanIdx];
      const pts = target.pts;
      if (pts.length === 0) return;
      if (atEnd) {
        const last = pts.length - 1;
        const ox = pts[last].x;
        const oy = pts[last].y;
        pts[last].x = nx;
        pts[last].y = ny;
        if (!target.isLine && pts.length >= 4) {
          const sx = nx - ox;
          const sy = ny - oy;
          const weights = [0.7, 0.42, 0.18];
          for (let w = 0; w < weights.length; w++) {
            const idx = last - 1 - w;
            if (idx > 0) {
              pts[idx].x += sx * weights[w];
              pts[idx].y += sy * weights[w];
            }
          }
        }
      } else {
        const ox = pts[0].x;
        const oy = pts[0].y;
        pts[0].x = nx;
        pts[0].y = ny;
        if (!target.isLine && pts.length >= 4) {
          const sx = nx - ox;
          const sy = ny - oy;
          const weights = [0.7, 0.42, 0.18];
          for (let w = 0; w < weights.length; w++) {
            const idx = 1 + w;
            if (idx < pts.length - 1) {
              pts[idx].x += sx * weights[w];
              pts[idx].y += sy * weights[w];
            }
          }
        }
      }
    };

    for (let j = 0; j < mSpans; j++) {
      const sp = spans[j];
      if (!sp.isLine) continue;
      const p0 = sp.pts[0];
      const p1 = sp.pts[sp.pts.length - 1];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.85) continue;
      const prevIdx = (j - 1 + mSpans) % mSpans;
      const nextIdx = (j + 1) % mSpans;
      const touchesStraightStem = spans[prevIdx].isLine || spans[nextIdx].isLine;
      const effSnapTanShort = touchesStraightStem ? snapTanShort : Math.tan((10.5 * Math.PI) / 180);
      const isShortCap = thinStroke && len <= 5.5;
      const tolH = isShortCap ? Math.max(0.5, len * effSnapTanShort) : Math.max(0.28, len * snapTanLong);
      const tolV = isShortCap ? Math.max(0.5, len * effSnapTanShort) : Math.max(0.28, len * snapTanLong);

      if (Math.abs(dy) <= tolH && Math.abs(dy) < Math.abs(dx)) {
        const midPt = sp.pts[sp.pts.length >> 1];
        const yAvg = isShortCap ? 0.5 * midPt.y + 0.25 * (p0.y + p1.y) : (p0.y + p1.y) * 0.5;
        p0.y = yAvg;
        p1.y = yAvg;
        propagateEndpoint(prevIdx, true, p0.x, yAvg);
        propagateEndpoint(nextIdx, false, p1.x, yAvg);
      } else if (Math.abs(dx) <= tolV && Math.abs(dx) < Math.abs(dy)) {
        const midPt = sp.pts[sp.pts.length >> 1];
        const xAvg = isShortCap ? 0.5 * midPt.x + 0.25 * (p0.x + p1.x) : (p0.x + p1.x) * 0.5;
        p0.x = xAvg;
        p1.x = xAvg;
        propagateEndpoint(prevIdx, true, xAvg, p0.y);
        propagateEndpoint(nextIdx, false, xAvg, p1.y);
      }
    }

    // Align co-level horizontal top caps and bottom feet within the same glyph (e.g. "M", "U")
    const horizLineIndices: number[] = [];
    for (let j = 0; j < mSpans; j++) {
      const sp = spans[j];
      if (!sp.isLine) continue;
      const p0 = sp.pts[0];
      const p1 = sp.pts[sp.pts.length - 1];
      if (Math.abs(p1.y - p0.y) <= 1e-4 && Math.abs(p1.x - p0.x) >= 0.85) {
        horizLineIndices.push(j);
      }
    }
    if (horizLineIndices.length >= 2) {
      const used = new Uint8Array(horizLineIndices.length);
      for (let a = 0; a < horizLineIndices.length; a++) {
        if (used[a]) continue;
        used[a] = 1;
        const group = [horizLineIndices[a]];
        const yRef = spans[horizLineIndices[a]].pts[0].y;
        for (let b = a + 1; b < horizLineIndices.length; b++) {
          if (used[b]) continue;
          const yCand = spans[horizLineIndices[b]].pts[0].y;
          if (Math.abs(yCand - yRef) <= 0.85) {
            used[b] = 1;
            group.push(horizLineIndices[b]);
          }
        }
        if (group.length >= 2) {
          let sumY = 0;
          for (const idx of group) sumY += spans[idx].pts[0].y;
          const yMean = sumY / group.length;
          for (const idx of group) {
            const p0 = spans[idx].pts[0];
            const p1 = spans[idx].pts[spans[idx].pts.length - 1];
            p0.y = yMean;
            p1.y = yMean;
            propagateEndpoint((idx - 1 + mSpans) % mSpans, true, p0.x, yMean);
            propagateEndpoint((idx + 1) % mSpans, false, p1.x, yMean);
          }
        }
      }
    }

    // Ensure shared endpoints between consecutive spans stay watertight after H/V snapping
    for (let j = 0; j < mSpans; j++) {
      const currEnd = spans[j].pts[spans[j].pts.length - 1];
      const nextStart = spans[(j + 1) % mSpans].pts[0];
      const mx = (currEnd.x + nextStart.x) * 0.5;
      const my = (currEnd.y + nextStart.y) * 0.5;
      currEnd.x = mx;
      currEnd.y = my;
      nextStart.x = mx;
      nextStart.y = my;
    }

    // Equalize stem & concentric bowl thickness on canonical "U" glyphs
    equalizeCanonicalUThickness(spans, thinStroke);

    // Lightly fair only curved spans (never straight lines or corners)
    if (opts.smoothPasses > 0) {
      for (const sp of spans) {
        if (!sp.isLine && sp.pts.length >= 6) {
          const effPasses = thinStroke
            ? 1
            : sp.pts.length >= 14
              ? Math.min(4, opts.smoothPasses + 2)
              : opts.smoothPasses;
          sp.pts = smoothOpenCurveSpan(sp.pts, effPasses);
        }
      }
    }

    // Regularize opposing wall stroke thickness on thin 2-cap ribbon glyphs (e.g. "S", "C")
    if (thinStroke) {
      regularizeThinRibbonThickness(spans);
    }
  }

  const segments: FittedSegment[] = [];
  let linesCount = 0;
  let curvesCount = 0;
  const errSq = thinStroke
    ? Math.min(opts.tolerance * opts.tolerance, 0.065)
    : opts.tolerance * opts.tolerance;

  const pushLine = (p: TracePoint, atCorner: boolean): void => {
    segments.push({ type: 'L', x1: 0, y1: 0, x2: 0, y2: 0, x: p.x, y: p.y, startsAtCorner: atCorner });
    linesCount++;
  };

  for (const sp of spans) {
    const d = sp.pts;
    const pEnd = d[d.length - 1];

    if (sp.isLine) {
      pushLine(pEnd, sp.atCorner);
      continue;
    }

    if (opts.polygonMode) {
      const keep = new Uint8Array(d.length);
      keep[0] = 1;
      keep[d.length - 1] = 1;
      rdp(d, 0, d.length - 1, opts.tolerance, keep);
      let first = true;
      for (let k = 1; k < d.length; k++) {
        if (!keep[k]) continue;
        pushLine(d[k], first && sp.atCorner);
        first = false;
      }
      continue;
    }

    const spanLen = openChainLength(d);
    const s = Math.min(1.6, spanLen * 0.33);
    const tStart =
      sp.tStart ??
      (() => {
        const qa = openChainPointAtArc(d, s);
        return normalize(qa.x - d[0].x, qa.y - d[0].y);
      })();
    const tEnd =
      sp.tEnd ??
      (() => {
        const qb = openChainPointAtArc(d, spanLen - s);
        return normalize(qb.x - pEnd.x, qb.y - pEnd.y);
      })();

    const beziers: Bez[] = [];
    const isTangentArch =
      (sp.tStart !== null || sp.tEnd !== null) &&
      d.length >= 6 &&
      tStart.x * tEnd.x + tStart.y * tEnd.y >= 0.45;

    let splitArch = false;
    if (isTangentArch) {
      const axis =
        sp.tStart && sp.tEnd
          ? normalize(sp.tStart.x + sp.tEnd.x, sp.tStart.y + sp.tEnd.y)
          : (sp.tStart ?? sp.tEnd)!;
      let maxProj = -Infinity;
      for (let i = 2; i <= d.length - 3; i++) {
        const proj = (d[i].x - d[0].x) * axis.x + (d[i].y - d[0].y) * axis.y;
        if (proj > maxProj) maxProj = proj;
      }
      if (maxProj >= 1.2) {
        let firstMax = 2;
        let lastMax = 2;
        let found = false;
        for (let i = 2; i <= d.length - 3; i++) {
          const proj = (d[i].x - d[0].x) * axis.x + (d[i].y - d[0].y) * axis.y;
          if (proj >= maxProj - 0.06) {
            if (!found) {
              firstMax = i;
              found = true;
            }
            lastMax = i;
          }
        }
        const kApex = Math.round((firstMax + lastMax) * 0.5);
        if (kApex >= 2 && kApex <= d.length - 3) {
          let tMid = { x: -axis.y, y: axis.x };
          if ((pEnd.x - d[0].x) * tMid.x + (pEnd.y - d[0].y) * tMid.y < 0) {
            tMid = { x: -tMid.x, y: -tMid.y };
          }
          const isSymmetricVerticalBowl =
            sp.tStart !== null &&
            sp.tEnd !== null &&
            Math.abs(axis.x) <= 0.05 &&
            Math.abs(d[0].y - pEnd.y) <= 0.5;
          if (isSymmetricVerticalBowl) {
            const xMid = 0.5 * (d[0].x + pEnd.x);
            if (Math.abs(d[kApex].x - xMid) <= 0.85) {
              d[kApex].x = xMid;
            }
          }
          const quadErrSq = Math.max(errSq * 2.2, 0.36);
          fitCubicRec(d, 0, kApex, tStart, { x: -tMid.x, y: -tMid.y }, quadErrSq, beziers, 0);
          fitCubicRec(d, kApex, d.length - 1, tMid, tEnd, quadErrSq, beziers, 0);
          if (isSymmetricVerticalBowl && beziers.length === 2) {
            const b0 = beziers[0];
            const b1 = beziers[1];
            const rx = 0.5 * Math.abs(pEnd.x - d[0].x);
            const ry = Math.abs(d[kApex].y - d[0].y);
            const kappa = 0.55228475;
            const rawV = 0.5 * (Math.abs(b0.c1.y - b0.p0.y) + Math.abs(b1.c2.y - b1.p3.y));
            const rawH = 0.5 * (Math.abs(b0.c2.x - b0.p3.x) + Math.abs(b1.c1.x - b1.p0.x));
            const vLen = thinStroke
              ? kappa * ry
              : Math.min(0.61 * ry, Math.max(0.5 * ry, rawV));
            const hLen = thinStroke
              ? kappa * rx
              : Math.min(0.61 * rx, Math.max(0.5 * rx, rawH));
            b0.c1.y = b0.p0.y + tStart.y * vLen;
            b1.c2.y = b1.p3.y + tEnd.y * vLen;
            b0.c2.x = b0.p3.x - tMid.x * hLen;
            b1.c1.x = b1.p0.x + tMid.x * hLen;
          }
          splitArch = true;
        }
      }
    }

    if (!splitArch) {
      fitCubicRec(d, 0, d.length - 1, tStart, tEnd, errSq, beziers, 0);
    }

    let first = true;
    for (const b of beziers) {
      segments.push({
        type: 'C',
        x1: b.c1.x,
        y1: b.c1.y,
        x2: b.c2.x,
        y2: b.c2.y,
        x: b.p3.x,
        y: b.p3.y,
        startsAtCorner: first && sp.atCorner,
      });
      curvesCount++;
      first = false;
    }
  }

  if (segments.length === 0) return null;

  const start = spans[0].pts[0];
  const result: FittedLoop = {
    startX: start.x,
    startY: start.y,
    segments,
    linesCount,
    curvesCount,
    cornersCount: spans.reduce((acc, s) => acc + (s.atCorner ? 1 : 0), 0),
  };
  return opts.preserveRoundedShoulders && !opts.polygonMode ? restoreRoundedShoulders(raw, result) : result;
}
