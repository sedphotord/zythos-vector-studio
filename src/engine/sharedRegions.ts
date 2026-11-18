// Interfaces in screen coordinates, oriented with their region on the right.
// Both faces reference the same interface, in opposite traversal directions.
import { fitOpenChain } from './tracer';
import type { TracePoint } from './tracer';
import type { VectorCommand } from './vectorizer';

type RGB = [number, number, number];
type Segment = Extract<VectorCommand, { type: 'L' | 'C' }>;

interface Edge {
  from: number;
  to: number;
  right: number;
  left: number;
}

export interface SharedRegionPatch {
  bounds: [number, number, number, number];
  originalColors: number[];
  contours: Map<number, VectorCommand[][]>;
}

function tracePatch(
  labels: Int32Array, pixels: Uint8ClampedArray, width: number,
  palette: RGB[], background: RGB, bounds: SharedRegionPatch['bounds'], fit: boolean
): Map<number, VectorCommand[][]> | null {
  const [x0, y0, x1, y1] = bounds;
  const points: TracePoint[] = [];
  const vertices = new Map<number, number>();
  const edges: Edge[] = [];
  const incident: number[][] = [];

  // Each crossing belongs to an edge of the sample grid and is computed exactly once.
  const crossing = (x: number, y: number, down: boolean, a: number, b: number): number => {
    const p = y * width + x;
    const key = p * 2 + Number(down);
    const existing = vertices.get(key);
    if (existing !== undefined) return existing;
    const ca = a < 0 ? background : palette[a];
    const cb = b < 0 ? background : palette[b];
    const dx = cb[0] - ca[0], dy = cb[1] - ca[1], dz = cb[2] - ca[2];
    const norm = dx * dx + dy * dy + dz * dz;
    const coverage = (q: number) =>
      ((pixels[q * 4] - ca[0]) * dx + (pixels[q * 4 + 1] - ca[1]) * dy + (pixels[q * 4 + 2] - ca[2]) * dz) / norm;
    const u = norm >= 120 ? Math.min(0.49, Math.max(0, coverage(p))) : 0;
    const v = norm >= 120 ? Math.max(0.51, Math.min(1, coverage(p + (down ? width : 1)))) : 1;
    const t = Math.max(0.18, Math.min(0.82, (0.5 - u) / (v - u)));
    const id = points.length;
    points.push({ x: x + 0.5 + (down ? 0 : t), y: y + 0.5 + (down ? t : 0) });
    incident.push([]);
    vertices.set(key, id);
    return id;
  };

  const add = (from: number, to: number, right: number, left: number) => {
    const id = edges.length;
    edges.push({ from, to, right, left });
    incident[from].push(id);
    incident[to].push(id);
  };

  for (let y = y0 - 1; y <= y1; y++) {
    for (let x = x0 - 1; x <= x1; x++) {
      const p = y * width + x;
      const a = labels[p], b = labels[p + 1], c = labels[p + width + 1], d = labels[p + width];
      if (a === b && a === c && a === d) continue;
      const sides: Array<{ id: number; right: number; left: number }> = [];
      if (a !== b) sides.push({ id: crossing(x, y, false, a, b), right: a, left: b });
      if (b !== c) sides.push({ id: crossing(x + 1, y, true, b, c), right: b, left: c });
      if (c !== d) sides.push({ id: crossing(x, y + 1, false, d, c), right: c, left: d });
      if (d !== a) sides.push({ id: crossing(x, y, true, a, d), right: d, left: a });
      if (sides.length === 2) {
        add(sides[0].id, sides[1].id, sides[0].right, sides[0].left);
      } else {
        const id = points.length;
        points.push({ x: x + 1, y: y + 1 });
        incident.push([]);
        for (const side of sides) add(side.id, id, side.right, side.left);
      }
    }
  }

  interface Arc { from: number; to: number; color: number; commands: Segment[] }
  const arcs: Arc[] = [];
  const used = new Uint8Array(edges.length);

  const addChain = (seed: number, start: number) => {
    const first = edges[seed];
    const forward = first.from === start;
    const path = [start];
    let vertex = start;
    let id = seed;
    while (!used[id]) {
      used[id] = 1;
      const e = edges[id];
      vertex = e.from === vertex ? e.to : e.from;
      path.push(vertex);
      if (vertex === start || incident[vertex].length !== 2) break;
      const [a, b] = incident[vertex];
      id = a === id ? b : a;
    }
    const samples = path.map(p => points[p]);
    const end = path[path.length - 1];
    const right = forward ? first.right : first.left;
    const left = forward ? first.left : first.right;
    const commands: Segment[] = fit ? fitOpenChain(samples, 0.42, 38) : roundChain(samples);
    if (right >= 0) arcs.push({ from: start, to: end, color: right, commands });
    if (left >= 0) {
      const reversed = commands.map((segment, i): Segment => {
        const p = i === 0 ? samples[0] : commands[i - 1];
        return segment.type === 'L' ? { type: 'L', x: p.x, y: p.y } : {
          type: 'C', x: p.x, y: p.y,
          x1: segment.x2, y1: segment.y2, x2: segment.x1, y2: segment.y1,
        };
      }).reverse();
      arcs.push({ from: end, to: start, color: left, commands: reversed });
    }
  };

  for (let v = 0; v < incident.length; v++) {
    if (incident[v].length === 2) continue;
    for (const id of incident[v]) if (!used[id]) addChain(id, v);
  }
  for (let i = 0; i < edges.length; i++) if (!used[i]) addChain(i, edges[i].from);

  const outgoing = new Map<number, number[]>();
  const key = (vertex: number, color: number) => vertex * palette.length + color;
  for (let i = 0; i < arcs.length; i++) {
    const arc = arcs[i];
    const k = key(arc.from, arc.color);
    const list = outgoing.get(k);
    if (list) list.push(i);
    else outgoing.set(k, [i]);
  }

  // A checkerboard junction can have two outgoing arcs for one color. Follow the
  // rightmost turn so regions touching at just one point keep their own loops.
  const traced = new Uint8Array(arcs.length);
  const contours = new Map<number, VectorCommand[][]>();
  for (let i = 0; i < arcs.length; i++) {
    if (traced[i]) continue;
    const { from, color } = arcs[i];
    const commands: VectorCommand[] = [{ ...points[from], type: 'M' }];
    let id = i;
    while (!traced[id]) {
      traced[id] = 1;
      const arc = arcs[id];
      const last = arc.commands[arc.commands.length - 1];
      const previous = last.type === 'C' ? { x: last.x2, y: last.y2 }
        : arc.commands[arc.commands.length - 2] ?? points[arc.from];
      const angle = Math.atan2(last.y - previous.y, last.x - previous.x);
      for (const segment of arc.commands) commands.push(segment);
      const options = outgoing.get(key(arc.to, color)) ?? [];
      let next = -1;
      let bestTurn = -Infinity;
      for (const candidate of options) {
        if (traced[candidate] && candidate !== i) continue;
        const first = arcs[candidate].commands[0];
        const tx = first.type === 'C' ? first.x1 : first.x;
        const ty = first.type === 'C' ? first.y1 : first.y;
        const turn = Math.atan2(ty - last.y, tx - last.x) - angle;
        const normalized = Math.atan2(Math.sin(turn), Math.cos(turn));
        if (normalized > bestTurn) { bestTurn = normalized; next = candidate; }
      }
      if (next < 0) return null;
      if (next === i) break;
      id = next;
    }
    commands.push({ type: 'Z' });
    const list = contours.get(color);
    if (list) list.push(commands);
    else contours.set(color, [commands]);
  }
  return contours;
}

/** Simplify the common samples once, with fixed endpoints and bounded deviation. */
function simplifyChain(samples: TracePoint[]): TracePoint[] {
  const keep = new Uint8Array(samples.length);
  const last = samples.length - 1;
  keep[0] = keep[last] = 1;
  const pending: Array<[number, number]> = [[0, last]];
  while (pending.length > 0) {
    const [start, end] = pending.pop()!;
    const a = samples[start], b = samples[end];
    const dx = b.x - a.x, dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let split = -1;
    let maxError = 0.33 ** 2;
    for (let i = start + 1; i < end; i++) {
      const x = samples[i].x - a.x, y = samples[i].y - a.y;
      const t = lenSq > 0 ? Math.max(0, Math.min(1, (x * dx + y * dy) / lenSq)) : 0;
      const error = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (error > maxError) { maxError = error; split = i; }
    }
    if (split < 0) continue;
    keep[split] = 1;
    pending.push([start, split], [split, end]);
  }
  return samples.filter((_, i) => keep[i]);
}

/** Round small bends without moving the shared junctions. */
function roundChain(raw: TracePoint[]): Segment[] {
  const samples = simplifyChain(raw);
  const out: Segment[] = [];
  for (let i = 1; i + 1 < samples.length; i++) {
    const a = samples[i - 1], b = samples[i], c = samples[i + 1];
    if (Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) < 0.01) continue;
    const forward = Math.min(0.3, 0.55 / Math.hypot(c.x - b.x, c.y - b.y));
    const back = Math.min(0.3, 0.55 / Math.hypot(a.x - b.x, a.y - b.y));
    const x = b.x + (c.x - b.x) * forward;
    const y = b.y + (c.y - b.y) * forward;
    const fromX = b.x + (a.x - b.x) * back;
    const fromY = b.y + (a.y - b.y) * back;
    out.push({ type: 'L', x: fromX, y: fromY });
    out.push({
      type: 'C', x, y,
      x1: (fromX + 2 * b.x) / 3, y1: (fromY + 2 * b.y) / 3,
      x2: (x + 2 * b.x) / 3, y2: (y + 2 * b.y) / 3,
    });
  }
  out.push({ ...samples[samples.length - 1], type: 'L' });
  return out;
}

/** Restore neutral tones only inside components whose original pixels support it. */
function repairNeutralTints(
  labels: Int32Array, pixels: Uint8ClampedArray, members: Int32Array, size: number, palette: RGB[]
): Array<[number, number]> {
  const groups = new Map<number, { points: number[]; sum: number }>();
  let neutralSamples = 0;
  for (let i = 0; i < size; i++) {
    const p = members[i], offset = p * 4;
    const r = pixels[offset], g = pixels[offset + 1], b = pixels[offset + 2];
    if (pixels[offset + 3] < 250 || Math.max(r, g, b) - Math.min(r, g, b) > 16) continue;
    neutralSamples++;
    const color = labels[p];
    const rgb = palette[color];
    if (Math.max(...rgb) - Math.min(...rgb) <= 14) continue;
    const lightness = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const group = groups.get(color);
    if (group) { group.points.push(p); group.sum += lightness; }
    else groups.set(color, { points: [p], sum: lightness });
  }
  if (neutralSamples < size * 0.9) return [];

  const changes: Array<[number, number]> = [];
  const paletteLimit = Math.min(64, palette.length + 4);
  for (const [color, { points, sum }] of groups) {
    if (points.length < 16) continue;
    const gray = Math.round(sum / points.length);
    let index = palette.findIndex(rgb => Math.max(...rgb) - Math.min(...rgb) <= 6 &&
      Math.abs(gray - (rgb[0] + rgb[1] + rgb[2]) / 3) <= 6);
    if (index < 0) {
      if (palette.length >= paletteLimit) continue;
      index = palette.length;
      palette.push([gray, gray, gray]);
    }
    for (const p of points) {
      changes.push([p, color]);
      labels[p] = index;
    }
  }
  return changes;
}

/** Flatten closed contours and fill them with the even-odd rule at pixel centres. */
function rasterizeContours(contours: VectorCommand[][], bounds: SharedRegionPatch['bounds']): Uint8Array {
  const [x0, y0, x1, y1] = bounds;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const crossings: number[][] = Array.from({ length: h }, () => []);
  for (const path of contours) {
    const polygon: TracePoint[] = [];
    let cx = 0, cy = 0;
    for (const c of path) {
      if (c.type === 'M' || c.type === 'L') { polygon.push({ x: c.x, y: c.y }); cx = c.x; cy = c.y; }
      else if (c.type === 'C') {
        for (let i = 1; i <= 8; i++) {
          const t = i / 8, m = 1 - t;
          polygon.push({
            x: m * m * m * cx + 3 * m * m * t * c.x1 + 3 * m * t * t * c.x2 + t * t * t * c.x,
            y: m * m * m * cy + 3 * m * m * t * c.y1 + 3 * m * t * t * c.y2 + t * t * t * c.y,
          });
        }
        cx = c.x; cy = c.y;
      }
    }
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      if (a.y === b.y) continue;
      const lo = Math.max(y0, Math.ceil(Math.min(a.y, b.y) - 0.5)), hi = Math.min(y1, Math.ceil(Math.max(a.y, b.y) - 0.5) - 1);
      for (let y = lo; y <= hi; y++) {
        crossings[y - y0].push(a.x + (y + 0.5 - a.y) * (b.x - a.x) / (b.y - a.y));
      }
    }
  }
  const out = new Uint8Array(w * h);
  for (let row = 0; row < h; row++) {
    const xs = crossings[row].sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      for (let x = Math.max(x0, Math.ceil(xs[i] - 0.5)); x <= Math.min(x1, Math.ceil(xs[i + 1] - 0.5) - 1); x++) out[row * w + x - x0] = 1;
    }
  }
  return out;
}

/**
 * Compare the fitted geometry with the label raster it was fitted to. Returns the worst
 * per-colour mismatch (fraction of that colour's area, XOR) so a bad fit can be rejected.
 */
function worstMismatch(
  contours: Map<number, VectorCommand[][]>, labels: Int32Array, width: number, bounds: SharedRegionPatch['bounds']
): number {
  const [x0, y0, x1, y1] = bounds;
  const w = x1 - x0 + 1;
  let worst = 0;
  for (const [color, paths] of contours) {
    const filled = rasterizeContours(paths, bounds);
    let area = 0, diff = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const want = labels[y * width + x] === color ? 1 : 0;
        area += want;
        if (want !== filled[(y - y0) * w + x - x0]) diff++;
      }
    }
    if (area > 0) worst = Math.max(worst, diff / area);
  }
  return worst;
}

/** Trace isolated, multitone emblems whose neighboring fills share visible seams. */
export function traceSharedNeutralRegions(
  labels: Int32Array, pixels: Uint8ClampedArray, width: number, height: number,
  palette: RGB[], background: RGB, repairTints = true, general = false
): SharedRegionPatch[] {
  const visited = new Uint8Array(labels.length);
  const queue = new Int32Array(labels.length);
  const counts = new Int32Array(palette.length);
  const neutral = palette.map(rgb => Math.max(...rgb) - Math.min(...rgb) <= 48);
  const patches: SharedRegionPatch[] = [];
  for (let seed = 0; seed < labels.length; seed++) {
    if (labels[seed] < 0 || visited[seed]) continue;
    queue[0] = seed;
    visited[seed] = 1;
    let size = 1;
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    let neutralArea = 0;
    counts.fill(0);
    for (let head = 0; head < size; head++) {
      const p = queue[head], x = p % width, y = (p - x) / width;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      const color = labels[p];
      counts[color]++;
      if (neutral[color]) neutralArea++;
      for (let dy = Math.max(-1, -y); dy <= Math.min(1, height - 1 - y); dy++) {
        for (let dx = Math.max(-1, -x); dx <= Math.min(1, width - 1 - x); dx++) {
          const q = p + dy * width + dx;
          if (labels[q] < 0 || visited[q]) continue;
          visited[q] = 1;
          queue[size++] = q;
        }
      }
    }
    if (size < (general ? 400 : 900) || (!general && neutralArea < size * 0.65) || x0 < 2 || y0 < 2 || x1 >= width - 2 || y1 >= height - 2) continue;
    const supportingColors = counts.filter(n => n >= size * 0.035).length;
    const footprint = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (supportingColors < (general ? 2 : 3) || footprint > 170000) continue;
    let inBounds = 0;
    for (let y = y0 - 1; y <= y1 + 1; y++) {
      for (let x = x0 - 1; x <= x1 + 1; x++) if (labels[y * width + x] >= 0) inBounds++;
    }
    if (inBounds !== size) continue;
    const bounds: SharedRegionPatch['bounds'] = [x0, y0, x1, y1];
    const originalColors = Array.from(counts.keys()).filter(color => counts[color] > 0);
    const paletteSize = palette.length;
    const changes = repairTints ? repairNeutralTints(labels, pixels, queue, size, palette) : [];
    // General mode fits lines and cubics to every shared chain and keeps the result only when
    // it still reproduces each colour's label raster; otherwise it falls back to bend rounding.
    let contours: Map<number, VectorCommand[][]> | null = null;
    if (general) {
      const fitted = tracePatch(labels, pixels, width, palette, background, bounds, true);
      if (fitted && worstMismatch(fitted, labels, width, bounds) <= 0.04) contours = fitted;
    }
    if (!contours) contours = tracePatch(labels, pixels, width, palette, background, bounds, false);
    if (contours) patches.push({ bounds, contours, originalColors });
    else {
      for (const [p, color] of changes) labels[p] = color;
      palette.length = paletteSize;
    }
  }
  return patches;
}
