import { createCanvas, get2d, type AnyCanvas } from "./canvas";
import { detectArtworkRegions, type ArtworkRegion } from "./regionDetection";
import {
  vectorizeSourceCanvas,
  buildSvgDocument,
  commandsToSvgPath as pathString,
  type VectorizationResult,
  type VectorCommand,
  type VectorLayer,
} from "./vectorizer";
import type { VectorizerParams } from "./presets";

export interface ProcessingProgress {
  phase:
    | "detecting"
    | "background"
    | "palette"
    | "contours"
    | "fitting"
    | "region"
    | "validation"
    | "decision"
    | "composing"
    | "cached";
  current?: number;
  total?: number;
  region?: ArtworkRegion;
  complexity?: string;
  selected?: boolean;
}
interface Piece {
  layer: VectorLayer;
  commands: VectorCommand[];
  bounds: ArtworkRegion;
  background: boolean;
  circle: boolean;
}
export interface RegionDecision extends ArtworkRegion {
  complexity: string;
  selected: boolean;
  reason: string;
  globalError: number | null;
  localError: number | null;
  globalNodes: number;
  localNodes: number | null;
}
const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const intersects = (a: ArtworkRegion, b: ArtworkRegion) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;
const inside = (a: ArtworkRegion, b: ArtworkRegion) =>
  a.x >= b.x &&
  a.y >= b.y &&
  a.x + a.width <= b.x + b.width &&
  a.y + a.height <= b.y + b.height;

/** Actual cubic extrema, not the control polygon, bound the visible shape. */
export function vectorPathBounds(commands: VectorCommand[]): ArtworkRegion {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity,
    previous = [0, 0];
  const add = (x: number, y: number) => {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  };
  for (const c of commands) {
    if (c.type === "Z") continue;
    if (c.type === "C") {
      const p0 = previous,
        p1 = [c.x1, c.y1],
        p2 = [c.x2, c.y2],
        p3 = [c.x, c.y];
      for (const axis of [0, 1]) {
        const a = -p0[axis] + 3 * p1[axis] - 3 * p2[axis] + p3[axis];
        const b = 2 * (p0[axis] - 2 * p1[axis] + p2[axis]),
          d = p1[axis] - p0[axis];
        const discriminant = b * b - 4 * a * d;
        const roots =
          Math.abs(a) < 1e-12
            ? Math.abs(b) < 1e-12
              ? []
              : [-d / b]
            : discriminant >= 0
              ? [
                  (-b + Math.sqrt(discriminant)) / (2 * a),
                  (-b - Math.sqrt(discriminant)) / (2 * a),
                ]
              : [];
        for (const t of roots)
          if (t > 0 && t < 1) {
            const s = 1 - t;
            add(
              s * s * s * p0[0] +
                3 * s * s * t * p1[0] +
                3 * s * t * t * p2[0] +
                t * t * t * p3[0],
              s * s * s * p0[1] +
                3 * s * s * t * p1[1] +
                3 * s * t * t * p2[1] +
                t * t * t * p3[1],
            );
          }
      }
    }
    add(c.x, c.y);
    previous = [c.x, c.y];
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function piecesOf(result: VectorizationResult): Piece[] {
  const pieces: Piece[] = [];
  for (const layer of result.layers) {
    let commands: VectorCommand[] = [];
    const flush = () => {
      if (!commands.length) return;
      const bounds = vectorPathBounds(commands);
      const background =
        Math.min(...layer.rgb) >= 235 &&
        bounds.x <= 1 &&
        bounds.y <= 1 &&
        bounds.x + bounds.width >= result.stats.width - 1 &&
        bounds.y + bounds.height >= result.stats.height - 1;
      const first = commands[0];
      const circle =
        first.type === "M" &&
        commands.length === 6 &&
        layer.circles.some(
          (c) =>
            Math.abs(first.x - c.cx - c.r) < 0.001 &&
            Math.abs(first.y - c.cy) < 0.001,
        );
      pieces.push({ layer, commands, bounds, background, circle });
      commands = [];
    };
    for (const c of layer.commands) {
      if (c.type === "M") flush();
      commands.push(c);
      if (c.type === "Z") flush();
    }
    flush();
  }
  return pieces;
}

function drawCommands(
  ctx: NonNullable<ReturnType<typeof get2d>>,
  commands: VectorCommand[],
) {
  for (const c of commands) {
    if (c.type === "M") ctx.moveTo(c.x, c.y);
    else if (c.type === "L") ctx.lineTo(c.x, c.y);
    else if (c.type === "C")
      ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else ctx.closePath();
  }
}
function render(
  pieces: Piece[],
  box: ArtworkRegion,
  w: number,
  h: number,
  antiGap: boolean,
  originalWidth: number,
) {
  const canvas = createCanvas(w, h),
    ctx = get2d(canvas, true)!;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, w, h);
  ctx.scale(w / box.width, h / box.height);
  ctx.translate(-box.x, -box.y);
  const groups = new Map<VectorLayer, Piece[]>();
  for (const p of pieces)
    if (intersects(p.bounds, box)) {
      const group = groups.get(p.layer) ?? [];
      group.push(p);
      groups.set(p.layer, group);
    }
  for (const [layer, group] of groups) {
    ctx.beginPath();
    for (const p of group) drawCommands(ctx, p.commands);
    ctx.fillStyle = layer.hex;
    ctx.fill("evenodd");
    if (antiGap && groups.size > 1) {
      ctx.strokeStyle = layer.hex;
      ctx.lineWidth = originalWidth >= 900 ? 0.24 : 0.36;
      ctx.stroke();
    }
  }
  return ctx.getImageData(0, 0, w, h).data;
}

function structure(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  threshold: number,
) {
  const mask = new Uint8Array(w * h),
    seen = new Uint8Array(w * h),
    queue = new Int32Array(w * h);
  for (let at = 0; at < mask.length; at++)
    mask[at] =
      (pixels[at * 4] + pixels[at * 4 + 1] + pixels[at * 4 + 2]) / 3 < threshold
        ? 1
        : 0;
  let components = 0,
    holes = 0,
    round = 0;
  for (let seed = 0; seed < mask.length; seed++) {
    if (seen[seed]) continue;
    const ink = mask[seed];
    let size = 1,
      head = 0,
      border = false,
      x0 = w,
      y0 = h,
      x1 = 0,
      y1 = 0;
    seen[seed] = 1;
    queue[0] = seed;
    while (head < size) {
      const at = queue[head++],
        x = at % w,
        y = Math.floor(at / w);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      for (const next of [
        x > 0 ? at - 1 : -1,
        x + 1 < w ? at + 1 : -1,
        y > 0 ? at - w : -1,
        y + 1 < h ? at + w : -1,
      ])
        if (next >= 0 && !seen[next] && mask[next] === ink) {
          seen[next] = 1;
          queue[size++] = next;
        }
    }
    if (ink && size >= 8) {
      components++;
      const ratio = (x1 - x0 + 1) / (y1 - y0 + 1),
        fill = size / ((x1 - x0 + 1) * (y1 - y0 + 1));
      if (ratio > 0.7 && ratio < 1.3 && fill > 0.6 && fill < 0.88) round++;
    } else if (!ink && !border && size >= 4) holes++;
  }
  return { components, holes, round };
}
function error(a: Uint8ClampedArray, b: Uint8ClampedArray) {
  let sum = 0;
  for (let p = 0; p < a.length; p += 4)
    for (let c = 0; c < 3; c++) sum += Math.abs(a[p + c] - b[p + c]);
  return sum / ((a.length / 4) * 3);
}

export function composeSelectedRegions(
  base: VectorizationResult,
  selected: Array<{ box: ArtworkRegion; result: VectorizationResult }>,
  antiGap: boolean,
) {
  if (!selected.length) return base;
  const pieces = piecesOf(base);
  const layers: VectorLayer[] = [];
  for (const layer of base.layers) {
    const kept = pieces.filter(
      (p) =>
        p.layer === layer &&
        !selected.some((s) => !p.background && inside(p.bounds, s.box)),
    );
    if (!kept.length) continue;
    const commands = kept.flatMap((p) => p.commands);
    const circles = layer.circles.filter(
      (c) =>
        !selected.some(
          (s) =>
            c.cx - c.r >= s.box.x &&
            c.cy - c.r >= s.box.y &&
            c.cx + c.r <= s.box.x + s.box.width &&
            c.cy + c.r <= s.box.y + s.box.height,
        ),
    );
    layers.push({
      ...layer,
      commands,
      pathData: pathString(commands),
      nonCircleCommands: kept
        .filter((p) => !p.circle)
        .flatMap((p) => p.commands),
      circles,
      pathCount: kept.length,
      nodeCount: commands.filter((c) => c.type === "L" || c.type === "C")
        .length,
    });
  }
  for (const { box, result } of selected)
    for (const layer of result.layers) {
      const commands = layer.commands.map((c): VectorCommand =>
        c.type === "Z"
          ? c
          : c.type === "C"
            ? {
                ...c,
                x: c.x + box.x,
                y: c.y + box.y,
                x1: c.x1 + box.x,
                y1: c.y1 + box.y,
                x2: c.x2 + box.x,
                y2: c.y2 + box.y,
              }
            : { ...c, x: c.x + box.x, y: c.y + box.y },
      );
      // Preserve each region's paint order. Grouping by hex here could put a white
      // counter over a different region's foreground.
      layers.push({
        ...layer,
        commands,
        pathData: pathString(commands),
        nonCircleCommands: layer.nonCircleCommands.map((c) =>
          c.type === "Z"
            ? c
            : c.type === "C"
              ? {
                  ...c,
                  x: c.x + box.x,
                  y: c.y + box.y,
                  x1: c.x1 + box.x,
                  y1: c.y1 + box.y,
                  x2: c.x2 + box.x,
                  y2: c.y2 + box.y,
                }
              : { ...c, x: c.x + box.x, y: c.y + box.y },
        ),
        circles: layer.circles.map((c) => ({
          ...c,
          cx: c.cx + box.x,
          cy: c.cy + box.y,
        })),
        areaPercentage:
          (layer.areaPercentage * (box.width * box.height)) /
          (base.stats.width * base.stats.height),
      });
    }
  layers.forEach((layer, i) => {
    layer.id = `zythos-layer-${i + 1}`;
    layer.index = i;
    for (const c of layer.circles) c.layerId = layer.id;
  });
  const nodes = base.nodes.filter(
    (n) =>
      !selected.some(
        (s) =>
          n.x >= s.box.x &&
          n.x <= s.box.x + s.box.width &&
          n.y >= s.box.y &&
          n.y <= s.box.y + s.box.height,
      ),
  );
  for (const { box, result } of selected)
    for (const n of result.nodes)
      nodes.push({ ...n, x: n.x + box.x, y: n.y + box.y });
  const totalPixels = layers.reduce((sum, l) => sum + l.pixelCount, 0);
  for (const layer of layers)
    layer.areaPercentage = totalPixels
      ? (layer.pixelCount / totalPixels) * 100
      : 0;
  const inSelected = (x: number, y: number) =>
    selected.some(
      (s) =>
        x >= s.box.x &&
        x <= s.box.x + s.box.width &&
        y >= s.box.y &&
        y <= s.box.y + s.box.height,
    );
  const primitives = (base.primitives ?? []).filter(
    (p) => !inSelected(p.x, p.y),
  );
  for (const { box, result } of selected)
    for (const p of result.primitives ?? [])
      primitives.push({ ...p, x: p.x + box.x, y: p.y + box.y });
  const primitiveCount = (kind: string) =>
    primitives.filter((p) => p.kind === kind).reduce((s, p) => s + p.count, 0);
  const svgString = buildSvgDocument(
    base.stats.width,
    base.stats.height,
    layers,
    antiGap,
  );
  const commands = layers.flatMap((l) => l.commands);
  return {
    ...base,
    layers,
    nodes,
    primitives,
    svgString,
    wireframePaths: layers.map((l) => l.pathData),
    stats: {
      ...base.stats,
      totalNodes: nodes.length,
      totalPaths: layers.reduce((s, l) => s + l.pathCount, 0),
      colorCount: new Set(layers.map((l) => l.hex)).size,
      svgBytes: new Blob([svgString]).size,
      circlesCount: layers.reduce((s, l) => s + l.circles.length, 0),
      cornersCount: nodes.filter((n) => n.isCorner).length,
      ellipsesCount: primitiveCount("ellipse"),
      roundRectsCount: primitiveCount("roundrect"),
      ellipticArcsCount: primitiveCount("arc"),
      linesCount: commands.filter((c) => c.type === "L").length,
      curvesCount: commands.filter((c) => c.type === "C").length,
    },
  };
}

/** One source in memory, four parameter variants: toggling background can reuse both results. */
export function createAutomaticVectorizer() {
  let source: AnyCanvas | null = null,
    revision = -1,
    aiSource: AnyCanvas | null = null,
    regions: ArtworkRegion[] | null = null;
  const results = new Map<string, VectorizationResult>();
  return async (
    input: AnyCanvas,
    params: VectorizerParams,
    sourceRevision = 0,
    ai: AnyCanvas | null = null,
    progress: (p: ProcessingProgress) => void = () => {},
    cancelled: () => boolean = () => false,
  ): Promise<VectorizationResult> => {
    const check = () => {
      if (cancelled())
        throw new DOMException("Superseded processing", "AbortError");
    };
    if (source !== input || revision !== sourceRevision || aiSource !== ai) {
      source = input;
      revision = sourceRevision;
      aiSource = ai;
      regions = null;
      results.clear();
    }
    const key = JSON.stringify(
      Object.keys(params)
        .sort()
        .map((key) => [key, params[key as keyof VectorizerParams]]),
    );
    const cached = results.get(key);
    if (cached) {
      results.delete(key);
      results.set(key, cached);
      progress({ phase: "cached" });
      return structuredClone({
        ...cached,
        stats: { ...cached.stats, cacheHit: true },
      });
    }
    const start = performance.now();
    progress({ phase: "detecting" });
    await yieldTask();
    check();
    regions ??= ai ? [] : detectArtworkRegions(input);
    const base = vectorizeSourceCanvas(input, params, sourceRevision, ai, (p) =>
      progress(p),
    );
    const pieces = piecesOf(base),
      selected: Array<{ box: ArtworkRegion; result: VectorizationResult }> = [],
      decisions: RegionDecision[] = [];
    const notify = (p: ProcessingProgress) =>
      progress({ ...p, total: regions!.length });
    for (let i = 0; i < regions.length; i++) {
      const box = regions[i];
      notify({ phase: "region", current: i + 1, region: box });
      await yieldTask();
      check();
      const relevant = pieces.filter(
        (p) => !p.background && intersects(p.bounds, box),
      );
      if (!relevant.length || relevant.some((p) => !inside(p.bounds, box))) {
        decisions.push({
          ...box,
          complexity: "mixed",
          selected: false,
          reason: "global-crossing-boundary",
          globalError: null,
          localError: null,
          globalNodes: relevant.reduce((s, p) => s + p.commands.length - 2, 0),
          localNodes: null,
        });
        continue;
      }
      const scale = Math.min(1, 384 / Math.max(box.width, box.height)),
        w = Math.max(8, Math.round(box.width * scale)),
        h = Math.max(8, Math.round(box.height * scale));
      const analysis = createCanvas(w, h),
        ctx = get2d(analysis, true)!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(input, box.x, box.y, box.width, box.height, 0, 0, w, h);
      const original = ctx.getImageData(0, 0, w, h).data,
        reference = [96, 160, 208].map((t) => structure(original, w, h, t));
      const panel = relevant.some(
        (p) =>
          p.commands.filter((c) => c.type === "L").length === 4 &&
          p.commands.every((c) => c.type !== "C") &&
          p.bounds.width * p.bounds.height > box.width * box.height * 0.4,
      );
      const complexity = panel
        ? "panel"
        : reference[1].round >= 12
          ? "repeated-shapes"
          : reference[1].components >= 3
            ? "typography"
            : "mixed";
      notify({ phase: "region", current: i + 1, region: box, complexity });
      const crop = createCanvas(box.width, box.height);
      get2d(crop)!.drawImage(
        input,
        box.x,
        box.y,
        box.width,
        box.height,
        0,
        0,
        box.width,
        box.height,
      );
      const localParams = {
        ...params,
        localProcessing: true,
        minArea:
          complexity === "repeated-shapes"
            ? Math.min(4, params.minArea)
            : params.minArea,
      };
      const local = vectorizeSourceCanvas(
        crop,
        localParams,
        sourceRevision,
        null,
        (p) => notify({ ...p, current: i + 1, region: box, complexity }),
      );
      if (params.colorCount > 0 && base.layers.length) {
        // An explicit palette limit belongs to the complete image. Assess local
        // geometry in that same palette rather than silently multiplying colors.
        for (const layer of local.layers) {
          const nearest = base.layers.reduce((best, candidate) => {
            const distance = (value: VectorLayer) =>
              value.rgb.reduce((sum, c, k) => sum + (c - layer.rgb[k]) ** 2, 0);
            return distance(candidate) < distance(best) ? candidate : best;
          });
          layer.hex = nearest.hex;
          layer.originalHex = nearest.hex;
          layer.rgb = [...nearest.rgb];
        }
      }
      notify({ phase: "validation", current: i + 1, region: box, complexity });
      const globalPixels = render(
        pieces,
        box,
        w,
        h,
        params.antiGap,
        base.stats.width,
      );
      const localPixels = render(
        piecesOf(local),
        { x: 0, y: 0, width: box.width, height: box.height },
        w,
        h,
        params.antiGap,
        box.width,
      );
      const globalError = error(original, globalPixels),
        localError = error(original, localPixels);
      const globalNodes = relevant.reduce(
          (s, p) =>
            s +
            p.commands.filter((c) => c.type === "L" || c.type === "C").length,
          0,
        ),
        localNodes = local.stats.totalNodes;
      const penalty = (pixels: Uint8ClampedArray) =>
        [96, 160, 208].reduce((sum, t, j) => {
          const s = structure(pixels, w, h, t);
          return (
            sum +
            Math.abs(s.components - reference[j].components) +
            Math.abs(s.holes - reference[j].holes)
          );
        }, 0);
      const globalPenalty = penalty(globalPixels),
        localPenalty = penalty(localPixels);
      // A small pixel improvement must not buy a much more complicated contour.
      // Large fidelity gains or repeated primitives can justify a bounded increase.
      const growth =
        localError < globalError * 0.8 || complexity === "repeated-shapes"
          ? 1.5
          : 1.1;
      let reason = "global-fidelity";
      if (localPenalty > globalPenalty) reason = "global-structure";
      else if (
        localNodes >
        Math.max(12, globalNodes * (panel ? Math.min(1.15, growth) : growth))
      )
        reason = "global-node-limit";
      else if (
        localError <= globalError * 0.95 ||
        (localError <= globalError * 1.02 && localNodes < globalNodes * 0.9)
      )
        reason = "local";
      if (reason === "local") selected.push({ box, result: local });
      decisions.push({
        ...box,
        complexity,
        selected: reason === "local",
        reason,
        globalError,
        localError,
        globalNodes,
        localNodes,
      });
      notify({
        phase: "decision",
        current: i + 1,
        region: box,
        complexity,
        selected: reason === "local",
      });
    }
    progress({
      phase: "composing",
      current: regions.length,
      total: regions.length,
    });
    await yieldTask();
    check();
    const output = composeSelectedRegions(base, selected, params.antiGap);
    output.stats = {
      ...output.stats,
      elapsedMs: Math.max(1, Math.round(performance.now() - start)),
      detectedRegions: regions.length,
      locallyProcessedRegions: selected.length,
      regionDecisions: decisions,
      cacheHit: false,
      coverageRefined:
        base.stats.coverageRefined ||
        selected.some((s) => s.result.stats.coverageRefined),
    };
    results.set(key, output);
    while (results.size > 4) results.delete(results.keys().next().value!);
    return structuredClone(output);
  };
}
