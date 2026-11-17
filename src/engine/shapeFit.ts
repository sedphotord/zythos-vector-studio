/**
 * Whole-shape fitting ("Formas enteras").
 * ---------------------------------------
 * Besides real circles (vectorizer.ts), traced loops that are really an ellipse or a
 * (rounded) rectangle are replaced by the exact primitive: 4 Bézier quarter-arcs for an
 * ellipse, 4 straight sides + 4 quarter-arcs for a rounded rectangle. Each fit is only
 * accepted when EVERY contour point lies within a tight geometric tolerance, so letters
 * and organic shapes are never forced into a primitive.
 */

export interface Pt {
  x: number;
  y: number;
}

export interface EllipseShape {
  kind: 'ellipse';
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  theta: number;
}

export interface RoundedRectShape {
  kind: 'roundrect';
  cx: number;
  cy: number;
  hw: number; // half width (local x)
  hh: number; // half height (local y)
  r: number; // corner radius (0 = sharp rectangle)
  theta: number;
}

export type FittedShape = EllipseShape | RoundedRectShape;

const KAPPA = 0.552284749831;

// ---------- small linear algebra ----------

function inv3(m: number[]): number[] | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const s = 1 / det;
  return [
    A * s,
    -(b * i - c * h) * s,
    (b * f - c * e) * s,
    B * s,
    (a * i - c * g) * s,
    -(a * f - c * d) * s,
    C * s,
    -(a * h - b * g) * s,
    (a * e - b * d) * s,
  ];
}

function mul3(a: number[], b: number[]): number[] {
  const r = new Array(9).fill(0);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}

/** Real roots of x^3 + p2 x^2 + p1 x + p0. */
function cubicRoots(p2: number, p1: number, p0: number): number[] {
  const q = (3 * p1 - p2 * p2) / 9;
  const r = (9 * p2 * p1 - 27 * p0 - 2 * p2 * p2 * p2) / 54;
  const disc = q * q * q + r * r;
  const shift = -p2 / 3;
  if (disc > 0) {
    const s = Math.cbrt(r + Math.sqrt(disc));
    const t = Math.cbrt(r - Math.sqrt(disc));
    return [shift + s + t];
  }
  const th = Math.acos(Math.max(-1, Math.min(1, r / Math.sqrt(-q * q * q || 1e-300))));
  const m = 2 * Math.sqrt(-q);
  return [
    shift + m * Math.cos(th / 3),
    shift + m * Math.cos((th + 2 * Math.PI) / 3),
    shift + m * Math.cos((th + 4 * Math.PI) / 3),
  ];
}

function eigenvectors3(m: number[]): number[][] {
  const tr = m[0] + m[4] + m[8];
  const minors =
    m[4] * m[8] - m[5] * m[7] + (m[0] * m[8] - m[2] * m[6]) + (m[0] * m[4] - m[1] * m[3]);
  const det =
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6]);
  const out: number[][] = [];
  for (const lam of cubicRoots(-tr, minors, -det)) {
    const r0 = [m[0] - lam, m[1], m[2]];
    const r1 = [m[3], m[4] - lam, m[5]];
    const r2 = [m[6], m[7], m[8] - lam];
    const cross = (u: number[], v: number[]) => [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const cands = [cross(r0, r1), cross(r0, r2), cross(r1, r2)];
    let best = cands[0];
    let bn = 0;
    for (const c of cands) {
      const n = Math.hypot(c[0], c[1], c[2]);
      if (n > bn) {
        bn = n;
        best = c;
      }
    }
    if (bn > 1e-12) out.push(best.map((v) => v / bn));
  }
  return out;
}

// ---------- ellipse ----------

/** Halir–Flusser direct least-squares ellipse fit (numerically stable Fitzgibbon). */
function fitEllipseDirect(pts: Pt[]): EllipseShape | null {
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;
  let sc = 0;
  for (const p of pts) sc += Math.hypot(p.x - mx, p.y - my);
  sc = sc / n || 1;

  const S1 = new Array(9).fill(0);
  const S2 = new Array(9).fill(0);
  const S3 = new Array(9).fill(0);
  for (const p of pts) {
    const x = (p.x - mx) / sc;
    const y = (p.y - my) / sc;
    const d1 = [x * x, x * y, y * y];
    const d2 = [x, y, 1];
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        S1[i * 3 + j] += d1[i] * d1[j];
        S2[i * 3 + j] += d1[i] * d2[j];
        S3[i * 3 + j] += d2[i] * d2[j];
      }
  }
  const S3i = inv3(S3);
  if (!S3i) return null;
  const S2t = [S2[0], S2[3], S2[6], S2[1], S2[4], S2[7], S2[2], S2[5], S2[8]];
  const T = mul3(S3i, S2t).map((v) => -v);
  const S2T = mul3(S2, T);
  const M = S1.map((v, i) => v + S2T[i]);
  // C1^-1 * M with C1 = [[0,0,2],[0,-1,0],[2,0,0]]
  const Mp = [
    M[6] / 2,
    M[7] / 2,
    M[8] / 2,
    -M[3],
    -M[4],
    -M[5],
    M[0] / 2,
    M[1] / 2,
    M[2] / 2,
  ];
  let a1: number[] | null = null;
  for (const v of eigenvectors3(Mp)) {
    if (4 * v[0] * v[2] - v[1] * v[1] > 0) {
      a1 = v;
      break;
    }
  }
  if (!a1) return null;
  const a2 = [
    T[0] * a1[0] + T[1] * a1[1] + T[2] * a1[2],
    T[3] * a1[0] + T[4] * a1[1] + T[5] * a1[2],
    T[6] * a1[0] + T[7] * a1[1] + T[8] * a1[2],
  ];
  const [A, B, C] = a1;
  const [D, E, F] = a2;
  const den = B * B - 4 * A * C;
  if (den >= 0) return null;
  const cxn = (2 * C * D - B * E) / den;
  const cyn = (2 * A * E - B * D) / den;
  const num = 2 * (A * E * E + C * D * D - B * D * E + den * F);
  const root = Math.sqrt((A - C) * (A - C) + B * B);
  const ra2 = (num * (A + C + root)) / (den * den);
  const rb2 = (num * (A + C - root)) / (den * den);
  if (!(ra2 > 0) || !(rb2 > 0)) return null;
  let theta: number;
  if (Math.abs(B) < 1e-12) theta = A < C ? 0 : Math.PI / 2;
  else theta = Math.atan2(C - A - root, B);
  return {
    kind: 'ellipse',
    cx: cxn * sc + mx,
    cy: cyn * sc + my,
    rx: Math.sqrt(ra2) * sc,
    ry: Math.sqrt(rb2) * sc,
    theta,
  };
}

function ellipseDistance(e: EllipseShape, p: Pt): number {
  const c = Math.cos(e.theta);
  const s = Math.sin(e.theta);
  const dx = p.x - e.cx;
  const dy = p.y - e.cy;
  const u = dx * c + dy * s;
  const v = -dx * s + dy * c;
  const q = Math.sqrt((u * u) / (e.rx * e.rx) + (v * v) / (e.ry * e.ry));
  if (q < 1e-9) return Math.min(e.rx, e.ry);
  // radial approximation: distance along the ray from the center
  return Math.abs(1 - 1 / q) * Math.hypot(u, v);
}

function tolerances(radius: number, noiseScale: number): { rms: number; peak: number } {
  const r = radius / noiseScale;
  return {
    rms: noiseScale * Math.min(0.5, Math.max(0.26, 0.18 + r * 0.0024)),
    peak: noiseScale * Math.min(1.25, Math.max(0.62, 0.46 + r * 0.005)),
  };
}

export function tryFitEllipse(pts: Pt[], noiseScale = 1): EllipseShape | null {
  if (pts.length < 20) return null;
  const e = fitEllipseDirect(pts);
  if (!e) return null;
  const minR = Math.min(e.rx, e.ry);
  const maxR = Math.max(e.rx, e.ry);
  if (minR < 4 * noiseScale || maxR / minR > 10) return null;
  // the contour must go all the way around
  let qMask = 0;
  const c = Math.cos(e.theta);
  const s = Math.sin(e.theta);
  for (const p of pts) {
    const u = (p.x - e.cx) * c + (p.y - e.cy) * s;
    const v = -(p.x - e.cx) * s + (p.y - e.cy) * c;
    qMask |= u >= 0 ? (v >= 0 ? 1 : 8) : v >= 0 ? 2 : 4;
  }
  if (qMask !== 15) return null;
  const tol = tolerances(minR, noiseScale);
  let sum = 0;
  for (const p of pts) {
    const d = ellipseDistance(e, p);
    if (d > tol.peak) return null;
    sum += d * d;
  }
  if (Math.sqrt(sum / pts.length) > tol.rms) return null;
  return e;
}

// ---------- rounded rectangle ----------

function convexHull(pts: Pt[]): Pt[] {
  const p = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Pt[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Signed distance from local point (u, v) to a centered rounded box. */
function roundBoxSdf(u: number, v: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(u) - (hw - r);
  const qy = Math.abs(v) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

export function tryFitRoundedRect(pts: Pt[], noiseScale = 1): RoundedRectShape | null {
  if (pts.length < 16) return null;
  const hull = convexHull(pts);
  if (hull.length < 3) return null;

  // Minimum-area enclosing rectangle (rotating calipers over hull edges)
  let best: { theta: number; area: number; cx: number; cy: number; hw: number; hh: number } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const theta = Math.atan2(b.y - a.y, b.x - a.x);
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of hull) {
      const u = p.x * c + p.y * s;
      const v = -p.x * s + p.y * c;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) {
      const mu = (minU + maxU) / 2;
      const mv = (minV + maxV) / 2;
      best = {
        theta,
        area,
        cx: mu * c - mv * s,
        cy: mu * s + mv * c,
        hw: (maxU - minU) / 2,
        hh: (maxV - minV) / 2,
      };
    }
  }
  if (!best) return null;
  let { theta } = best;
  // Snap near-axis-aligned boxes exactly to 0°/90° (they almost always are)
  const deg = ((theta * 180) / Math.PI) % 90;
  const off = deg < -45 ? deg + 90 : deg > 45 ? deg - 90 : deg;
  if (Math.abs(off) < 2) theta = theta - (off * Math.PI) / 180;

  const c = Math.cos(theta);
  const s = Math.sin(theta);
  // Re-measure extents in the (possibly snapped) frame using all points
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const loc = pts.map((p) => {
    const u = p.x * c + p.y * s;
    const v = -p.x * s + p.y * c;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    return { u, v };
  });
  const hw = (maxU - minU) / 2;
  const hh = (maxV - minV) / 2;
  const mu = (minU + maxU) / 2;
  const mv = (minV + maxV) / 2;
  if (Math.min(hw, hh) < 3 * noiseScale) return null;
  for (const q of loc) {
    q.u -= mu;
    q.v -= mv;
  }

  const rmsFor = (r: number) => {
    let sum = 0;
    for (const q of loc) {
      const d = roundBoxSdf(q.u, q.v, hw, hh, r);
      sum += d * d;
    }
    return sum / loc.length;
  };
  // Golden-section search for the corner radius
  let lo = 0;
  let hi = Math.min(hw, hh);
  const gr = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - gr * (hi - lo);
  let x2 = lo + gr * (hi - lo);
  let f1 = rmsFor(x1);
  let f2 = rmsFor(x2);
  for (let it = 0; it < 28; it++) {
    if (f1 < f2) {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - gr * (hi - lo);
      f1 = rmsFor(x1);
    } else {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + gr * (hi - lo);
      f2 = rmsFor(x2);
    }
  }
  let r = (lo + hi) / 2;
  if (rmsFor(0) <= rmsFor(r) * 1.02) r = 0;
  if (r < 0.75 * noiseScale) r = 0;
  // A fully rounded short side is a stadium/capsule: keep it, but a circle-like box is
  // left to the circle/ellipse fitters.
  if (r >= Math.min(hw, hh) * 0.98 && Math.abs(hw - hh) < 0.1 * Math.max(hw, hh)) return null;

  const tol = tolerances(Math.min(hw, hh), noiseScale);
  let sum = 0;
  for (const q of loc) {
    const d = Math.abs(roundBoxSdf(q.u, q.v, hw, hh, r));
    if (d > tol.peak) return null;
    sum += d * d;
  }
  if (Math.sqrt(sum / loc.length) > tol.rms) return null;

  return {
    kind: 'roundrect',
    cx: mu * c - mv * s,
    cy: mu * s + mv * c,
    hw,
    hh,
    r,
    theta,
  };
}

// ---------- emission ----------

export type ShapeCmd =
  | { type: 'M'; x: number; y: number }
  | { type: 'L'; x: number; y: number }
  | { type: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { type: 'Z' };

interface LocalSeg {
  type: 'L' | 'C';
  pts: Pt[]; // L: [end]; C: [c1, c2, end]
}

function localPath(shape: FittedShape): { start: Pt; segs: LocalSeg[] } {
  if (shape.kind === 'ellipse') {
    const a = shape.rx;
    const b = shape.ry;
    const ka = KAPPA * a;
    const kb = KAPPA * b;
    return {
      start: { x: a, y: 0 },
      segs: [
        { type: 'C', pts: [{ x: a, y: kb }, { x: ka, y: b }, { x: 0, y: b }] },
        { type: 'C', pts: [{ x: -ka, y: b }, { x: -a, y: kb }, { x: -a, y: 0 }] },
        { type: 'C', pts: [{ x: -a, y: -kb }, { x: -ka, y: -b }, { x: 0, y: -b }] },
        { type: 'C', pts: [{ x: ka, y: -b }, { x: a, y: -kb }, { x: a, y: 0 }] },
      ],
    };
  }
  const { hw, hh, r } = shape;
  const k = KAPPA * r;
  const segs: LocalSeg[] = [];
  const line = (x: number, y: number) => segs.push({ type: 'L', pts: [{ x, y }] });
  const arc = (c1: Pt, c2: Pt, e: Pt) => segs.push({ type: 'C', pts: [c1, c2, e] });
  // clockwise in screen coords (y down): right side going down, then bottom, left, top
  line(hw, hh - r);
  if (r > 0) arc({ x: hw, y: hh - r + k }, { x: hw - r + k, y: hh }, { x: hw - r, y: hh });
  line(-hw + r, hh);
  if (r > 0) arc({ x: -hw + r - k, y: hh }, { x: -hw, y: hh - r + k }, { x: -hw, y: hh - r });
  line(-hw, -hh + r);
  if (r > 0) arc({ x: -hw, y: -hh + r - k }, { x: -hw + r - k, y: -hh }, { x: -hw + r, y: -hh });
  line(hw - r, -hh);
  if (r > 0) arc({ x: hw - r + k, y: -hh }, { x: hw, y: -hh + r - k }, { x: hw, y: -hh + r });
  return { start: { x: hw, y: -hh + r }, segs };
}

/** Closed path commands for the shape, mapped to output space; holes run reversed. */
export function shapeCommands(
  shape: FittedShape,
  scaleX: number,
  scaleY: number,
  isHole: boolean
): { commands: ShapeCmd[]; nodes: Pt[]; lines: number; curves: number } {
  const { start, segs } = localPath(shape);
  const c = Math.cos(shape.theta);
  const s = Math.sin(shape.theta);
  const tf = (p: Pt): Pt => ({
    x: (shape.cx + p.x * c - p.y * s) * scaleX,
    y: (shape.cy + p.x * s + p.y * c) * scaleY,
  });

  // Build as a list of (from -> seg) so it can be reversed for holes
  let segList = segs.map((seg, i) => ({
    seg,
    from: i === 0 ? start : segs[i - 1].pts[segs[i - 1].pts.length - 1],
  }));
  let first = start;
  if (isHole) {
    segList = segList
      .slice()
      .reverse()
      .map(({ seg, from }) => {
        const end = seg.pts[seg.pts.length - 1];
        const rev: LocalSeg =
          seg.type === 'L'
            ? { type: 'L', pts: [from] }
            : { type: 'C', pts: [seg.pts[1], seg.pts[0], from] };
        return { seg: rev, from: end };
      });
    first = segList[0].from;
  }

  const commands: ShapeCmd[] = [];
  const nodes: Pt[] = [];
  const f = tf(first);
  commands.push({ type: 'M', x: f.x, y: f.y });
  let lines = 0;
  let curves = 0;
  for (const { seg } of segList) {
    const e = tf(seg.pts[seg.pts.length - 1]);
    if (seg.type === 'L') {
      commands.push({ type: 'L', x: e.x, y: e.y });
      lines++;
    } else {
      const c1 = tf(seg.pts[0]);
      const c2 = tf(seg.pts[1]);
      commands.push({ type: 'C', x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: e.x, y: e.y });
      curves++;
    }
    nodes.push(e);
  }
  commands.push({ type: 'Z' });
  return { commands, nodes, lines, curves };
}

// ---------- partial elliptic arcs ----------

export interface ArcSegment {
  type: 'L' | 'C';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x: number;
  y: number;
  startsAtCorner: boolean;
}

export interface ArcLoop {
  startX: number;
  startY: number;
  segments: ArcSegment[];
  linesCount: number;
  curvesCount: number;
  cornersCount: number;
}

function ellipseParam(e: EllipseShape, p: Pt): number {
  const c = Math.cos(e.theta);
  const s = Math.sin(e.theta);
  const dx = p.x - e.cx;
  const dy = p.y - e.cy;
  const u = dx * c + dy * s;
  const v = -dx * s + dy * c;
  return Math.atan2(v / e.ry, u / e.rx);
}

function ellipsePoint(e: EllipseShape, t: number): Pt {
  const c = Math.cos(e.theta);
  const s = Math.sin(e.theta);
  const u = e.rx * Math.cos(t);
  const v = e.ry * Math.sin(t);
  return { x: e.cx + u * c - v * s, y: e.cy + u * s + v * c };
}

function ellipseTangent(e: EllipseShape, t: number): Pt {
  const c = Math.cos(e.theta);
  const s = Math.sin(e.theta);
  const u = -e.rx * Math.sin(t);
  const v = e.ry * Math.cos(t);
  return { x: u * c - v * s, y: u * s + v * c };
}

// For an elongated ellipse, radial distance exaggerates raster errors near the ends.
// Measure displacement along the local normal instead when testing samples near an arc.
function ellipseNormalDistance(e: EllipseShape, p: Pt): number {
  const t = ellipseParam(e, p);
  const point = ellipsePoint(e, t);
  const tangent = ellipseTangent(e, t);
  return Math.abs((p.x - point.x) * tangent.y - (p.y - point.y) * tangent.x) /
    Math.hypot(tangent.x, tangent.y);
}

/**
 * Ellipse that a large part of the contour follows, found by iterative inlier refitting:
 * the parts that leave it (a letter touching an oval's edge) are ignored.
 */
export function robustEllipse(pts: Pt[], noiseScale: number): EllipseShape | null {
  if (pts.length < 30) return null;
  // The convex envelope leaves out deep notches, such as lettering cutting into a badge.
  // Refitting still uses raw outline samples so the envelope cannot fill those notches.
  const large = pts.length >= 180;
  const hull = large ? convexHull(pts) : [];
  let e = (hull.length >= 12 ? fitEllipseDirect(hull) : null) ?? fitEllipseDirect(pts);
  if (!e) return null;
  const distance = large ? ellipseNormalDistance : ellipseDistance;
  let inl: Pt[] = pts;
  // Progressive trimming: start loose (the first fit is pulled by the outliers), tighten.
  const schedule = [0.25, 0.14, 0.08, 0, 0];
  for (let it = 0; it < schedule.length; it++) {
    const cur: EllipseShape = e;
    const tol = tolerances(Math.min(cur.rx, cur.ry), noiseScale);
    const thr = Math.max(tol.peak * 1.6, schedule[it] * Math.min(cur.rx, cur.ry));
    const next = pts.filter((p) => distance(cur, p) <= thr);
    if (next.length < 24) return null;
    const refit = fitEllipseDirect(next);
    if (!refit) return null;
    e = refit;
    inl = next;
  }
  const fin: EllipseShape = e;
  const minR = Math.min(fin.rx, fin.ry);
  const maxR = Math.max(fin.rx, fin.ry);
  if (minR < 6 * noiseScale || maxR / minR > 8) return null;
  const tol = tolerances(minR, noiseScale);
  const strict = inl.filter((p) => distance(fin, p) <= tol.peak);
  if (strict.length < pts.length * (large ? 0.55 : 0.4)) return null;
  // inliers must sweep at least half the ellipse
  const bins = new Uint8Array(12);
  for (const p of strict) {
    const t = ellipseParam(fin, p);
    bins[Math.min(11, Math.floor(((t + Math.PI) / (2 * Math.PI)) * 12))] = 1;
  }
  let covered = 0;
  for (const b of bins) covered += b;
  if (covered < (large ? 9 : 6)) return null;
  return fin;
}

function bezAt(x0: number, y0: number, s: ArcSegment, t: number): Pt {
  if (s.type === 'L') return { x: x0 + (s.x - x0) * t, y: y0 + (s.y - y0) * t };
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * x0 + b * s.x1 + c * s.x2 + d * s.x,
    y: a * y0 + b * s.y1 + c * s.y2 + d * s.y,
  };
}

function unwrap(d: number): number {
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * Replaces runs of fitted segments that lie on the contour's dominant ellipse by exact
 * elliptic arcs (<= 90 deg Bezier pieces). The rest of the outline is kept as traced, and
 * the neighbors are re-attached to the projected arc endpoints so the path stays
 * continuous. Returns null when nothing was replaced.
 */
export function applyEllipticArcs(
  loop: ArcLoop,
  rawPts: Pt[],
  noiseScale = 1
): { loop: ArcLoop; arcs: number } | null {
  const n = loop.segments.length;
  if (n < 3) return null;
  const e = robustEllipse(rawPts, noiseScale);
  if (!e) return null;
  const large = rawPts.length >= 180;
  const distance = large ? ellipseNormalDistance : ellipseDistance;
  const tol = tolerances(Math.min(e.rx, e.ry), noiseScale).peak * (large ? 1.45 : 1);

  // start point of each segment
  const sx = new Float64Array(n);
  const sy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    sx[i] = i === 0 ? loop.startX : loop.segments[i - 1].x;
    sy[i] = i === 0 ? loop.startY : loop.segments[i - 1].y;
  }
  const on = new Uint8Array(n);
  const sweep = new Float64Array(n);
  let onCount = 0;
  for (let i = 0; i < n; i++) {
    const s = loop.segments[i];
    let ok = distance(e, { x: sx[i], y: sy[i] }) <= tol;
    let prevT = ellipseParam(e, { x: sx[i], y: sy[i] });
    let total = 0;
    let sign = 0;
    for (let k = 1; k <= 4 && ok; k++) {
      const p = bezAt(sx[i], sy[i], s, k / 4);
      if (distance(e, p) > tol) ok = false;
      const t = ellipseParam(e, p);
      const d = unwrap(t - prevT);
      if (sign === 0 && Math.abs(d) > 1e-6) sign = Math.sign(d);
      else if (sign !== 0 && d * sign < -1e-3) ok = false; // must move monotonically
      total += d;
      prevT = t;
    }
    if (ok) {
      on[i] = 1;
      sweep[i] = total;
      onCount++;
    }
  }
  if (onCount === 0 || onCount === n) return null;

  // rotate so index 0 is an off-ellipse segment (runs never wrap)
  let first = 0;
  while (on[first]) first++;
  const order = Array.from({ length: n }, (_, k) => (first + k) % n);

  const MIN_SWEEP = (25 * Math.PI) / 180;
  const out: ArcSegment[] = [];
  let startX = sx[first];
  let startY = sy[first];
  let arcs = 0;
  let k = 0;
  while (k < n) {
    const i = order[k];
    if (!on[i]) {
      out.push({ ...loop.segments[i] });
      k++;
      continue;
    }
    // maximal run moving in one direction along the ellipse
    let j = k;
    let total = 0;
    const dir = Math.sign(sweep[i]);
    while (j < n && on[order[j]] && Math.sign(sweep[order[j]]) === dir) {
      total += sweep[order[j]];
      j++;
    }
    const runSegs = j - k;
    if (Math.abs(total) < MIN_SWEEP || (runSegs < 2 && Math.abs(total) < Math.PI / 4)) {
      for (let q = k; q < j; q++) out.push({ ...loop.segments[order[q]] });
      k = j;
      continue;
    }
    // project the run start onto the ellipse and re-attach the previous segment
    const a = order[k];
    const b = order[j - 1];
    const t0 = ellipseParam(e, { x: sx[a], y: sy[a] });
    const P = ellipsePoint(e, t0);
    const dxs = P.x - sx[a];
    const dys = P.y - sy[a];
    if (out.length > 0) {
      const prev = out[out.length - 1];
      prev.x = P.x;
      prev.y = P.y;
      if (prev.type === 'C') {
        prev.x2 += dxs;
        prev.y2 += dys;
      }
    } else {
      startX = P.x;
      startY = P.y;
    }
    const tEnd = t0 + total;
    const pieces = Math.max(1, Math.ceil(Math.abs(total) / (Math.PI / 2)));
    const step = total / pieces;
    const alpha = (4 / 3) * Math.tan(step / 4);
    for (let q = 0; q < pieces; q++) {
      const ta = t0 + step * q;
      const tb = q === pieces - 1 ? tEnd : t0 + step * (q + 1);
      const A = ellipsePoint(e, ta);
      const B = ellipsePoint(e, tb);
      const dA = ellipseTangent(e, ta);
      const dB = ellipseTangent(e, tb);
      out.push({
        type: 'C',
        x1: A.x + alpha * dA.x,
        y1: A.y + alpha * dA.y,
        x2: B.x - alpha * dB.x,
        y2: B.y - alpha * dB.y,
        x: B.x,
        y: B.y,
        startsAtCorner: q === 0 ? loop.segments[a].startsAtCorner : false,
      });
    }
    arcs++;
    // the next segment starts at the projected run end: shift its first control point
    const Q = ellipsePoint(e, tEnd);
    const endOrig = loop.segments[b];
    const dxe = Q.x - endOrig.x;
    const dye = Q.y - endOrig.y;
    if (j < n) {
      const nx = { ...loop.segments[order[j]] };
      if (nx.type === 'C') {
        nx.x1 += dxe;
        nx.y1 += dye;
      }
      out.push(nx);
      j++;
    } else {
      // run reaches the loop end: the loop start moves with it
      startX = Q.x;
      startY = Q.y;
      if (out[0].type === 'C') {
        out[0].x1 += dxe;
        out[0].y1 += dye;
      }
    }
    k = j;
  }
  if (arcs === 0) return null;

  // the closing segment must end exactly at the (possibly moved) start point
  const last = out[out.length - 1];
  if (Math.hypot(last.x - startX, last.y - startY) > 1e-9) {
    const dx = startX - last.x;
    const dy = startY - last.y;
    last.x = startX;
    last.y = startY;
    if (last.type === 'C') {
      last.x2 += dx;
      last.y2 += dy;
    }
  }

  let lines = 0;
  let curves = 0;
  let corners = 0;
  for (const s of out) {
    if (s.type === 'L') lines++;
    else curves++;
    if (s.startsAtCorner) corners++;
  }
  return {
    loop: { startX, startY, segments: out, linesCount: lines, curvesCount: curves, cornersCount: corners },
    arcs,
  };
}
