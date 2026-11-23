import { createCanvas, get2d, type AnyCanvas } from "./canvas";
import type { VectorizationResult } from "./vectorizer";

type PaletteCluster = { rgb: [number, number, number]; pixels: number };

function isEligibleCanvas(source: AnyCanvas) {
  const { width, height } = source;
  // At 48 px the pixel grid could not distinguish loss of a real letter edge.
  if (Math.min(width, height) < 64 || Math.max(width, height) > 320) return null;
  const pixels = get2d(source, true)?.getImageData(0, 0, width, height).data;
  if (!pixels) return null;
  return pixels;
}

function lightOpaqueBackground(
  source: AnyCanvas,
  pixels: Uint8ClampedArray,
) {
  const { width, height } = source;
  let borderOutliers = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] !== 255) return false;
    const x = (i / 4) % width,
      y = Math.floor(i / 4 / width);
    const min = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    if ((!x || !y || x === width - 1 || y === height - 1) && min < 215)
      borderOutliers++;
  }
  return borderOutliers <= (width + height) * 0.05;
}

/** Test whether a light panel contains one dominant saturated ink. */
export function singleHue(source: AnyCanvas): boolean {
  const pixels = isEligibleCanvas(source);
  if (!pixels || !lightOpaqueBackground(source, pixels)) return false;
  const { width, height } = source;
  const hues = new Array(12).fill(0);
  let chromatic = 0,
    neutral = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2],
      max = Math.max(r, g, b),
      min = Math.min(r, g, b);
    const chroma = max - min;
    if (chroma < 60) {
      if (max < 150) neutral++;
      continue;
    }
    const hue =
      max === r
        ? (g - b) / chroma
        : max === g
          ? (b - r) / chroma + 2
          : (r - g) / chroma + 4;
    hues[(Math.round(hue * 2) + 12) % 12]++;
    chromatic++;
  }
  if (chromatic < width * height * 0.04 || neutral > chromatic * 0.01)
    return false;
  const peak = hues.indexOf(Math.max(...hues));
  return (
    hues[peak] >= chromatic * 0.9 &&
    hues[peak] + hues[(peak + 1) % 12] + hues[(peak + 11) % 12] >=
      chromatic * 0.995
  );
}

/**
 * Estimate the number of semantic inks from pixels that are well inside a
 * light opaque panel. Antialiased blends are deliberately excluded, so the
 * candidate count represents the artwork rather than JPEG fringes.
 */
export function reducedPaletteCandidates(source: AnyCanvas): number[] {
  if (singleHue(source)) return [2];
  const pixels = isEligibleCanvas(source);
  if (!pixels || !lightOpaqueBackground(source, pixels)) return [];
  const { width, height } = source;
  const background: [number, number, number] = [pixels[0], pixels[1], pixels[2]];
  const samples: { rgb: [number, number, number]; depth: number }[] = [];
  for (let i = 0; i < pixels.length; i += 4) {
    const rgb: [number, number, number] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const depth = Math.max(
      Math.abs(rgb[0] - background[0]),
      Math.abs(rgb[1] - background[1]),
      Math.abs(rgb[2] - background[2]),
    );
    if (depth >= 88) samples.push({ rgb, depth });
  }
  if (samples.length < width * height * 0.015) return [];
  samples.sort((a, b) => b.depth - a.depth);
  const clusters: PaletteCluster[] = [];
  for (const sample of samples) {
    let nearest: PaletteCluster | null = null;
    let nearestDistance = Infinity;
    for (const cluster of clusters) {
      const distance = Math.hypot(
        sample.rgb[0] - cluster.rgb[0],
        sample.rgb[1] - cluster.rgb[1],
        sample.rgb[2] - cluster.rgb[2],
      );
      if (distance < nearestDistance) {
        nearest = cluster;
        nearestDistance = distance;
      }
    }
    if (!nearest || nearestDistance > 44) {
      if (clusters.length < 5) clusters.push({ rgb: sample.rgb, pixels: 1 });
      continue;
    }
    const count = nearest.pixels + 1;
    nearest.rgb = [
      Math.round((nearest.rgb[0] * nearest.pixels + sample.rgb[0]) / count),
      Math.round((nearest.rgb[1] * nearest.pixels + sample.rgb[1]) / count),
      Math.round((nearest.rgb[2] * nearest.pixels + sample.rgb[2]) / count),
    ];
    nearest.pixels = count;
  }
  const significant = clusters.filter((cluster) => cluster.pixels >= samples.length * 0.025);
  if (significant.length < 1 || significant.length > 3) return [];
  return [significant.length + 1];
}

function render(
  result: VectorizationResult,
  width: number,
  height: number,
  antiGap: boolean,
) {
  const ctx = get2d(createCanvas(width, height), true);
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.lineJoin = "round";
  ctx.lineWidth = 0.36;
  for (const layer of result.layers) {
    const path = new Path2D(layer.pathData);
    ctx.fillStyle = ctx.strokeStyle = layer.hex;
    ctx.fill(path, "evenodd");
    if (antiGap && result.layers.length > 1) ctx.stroke(path);
  }
  return ctx.getImageData(0, 0, width, height).data;
}

function depth(pixels: Uint8ClampedArray, i: number) {
  return 255 - Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
}

// Retain one matching region for each supported ink island and enclosed gap.
// The exterior is not a feature. Ignore isolated subpixel JPEG flecks.
function regions(
  input: Uint8ClampedArray,
  rendering: Uint8ClampedArray,
  width: number,
  height: number,
  level: number,
) {
  const seen = new Uint8Array(width * height),
    queue = new Int32Array(seen.length);
  let missing = 0,
    islands = 0,
    holes = 0;
  for (let start = 0; start < seen.length; start++) {
    if (seen[start]) continue;
    const ink = depth(input, start * 4) >= level;
    let size = 1,
      hits = 0,
      border = false;
    queue[0] = start;
    seen[start] = 1;
    for (let j = 0; j < size; j++) {
      const p = queue[j],
        x = p % width,
        y = Math.floor(p / width);
      border ||= x === 0 || y === 0 || x === width - 1 || y === height - 1;
      if ((depth(rendering, p * 4) >= level) === ink) hits++;
      for (const q of [
        x ? p - 1 : -1,
        x + 1 < width ? p + 1 : -1,
        y ? p - width : -1,
        y + 1 < height ? p + width : -1,
      ]) {
        if (q < 0 || seen[q] || (depth(input, q * 4) >= level) !== ink) continue;
        seen[q] = 1;
        queue[size++] = q;
      }
    }
    if ((ink || !border) && size >= 3) {
      if (ink) islands++;
      else holes++;
      if (hits < size * 0.5) missing++;
    }
  }
  return { missing, islands, holes };
}
/** Compare both renderings on the source grid. Local checks keep small details
 * from being outweighed by a large uniform area. */
export function preferReducedInk(
  source: AnyCanvas,
  original: VectorizationResult,
  reduced: VectorizationResult,
  antiGap: boolean,
) {
  if (
    reduced.stats.totalNodes > original.stats.totalNodes * 0.85 ||
    typeof Path2D === "undefined"
  )
    return false;
  const { width, height } = source;
  const input = get2d(source, true)?.getImageData(0, 0, width, height).data;
  const before = render(original, width, height, antiGap),
    after = render(reduced, width, height, antiGap);
  if (!input || !before || !after) return false;
  // A change in ink brightness can erase a visible contour even when the
  // saturation mask stays intact. Compare both silhouettes at two light levels.
  for (const level of [128, 160]) {
    let changed = 0, occupied = 0;
    for (let i = 0; i < before.length; i += 4) {
      const oldInk = before[i] + before[i+1] + before[i+2] < 3 * level;
      const newInk = after[i] + after[i+1] + after[i+2] < 3 * level;
      if (oldInk || newInk) occupied++;
      if (oldInk !== newInk) changed++;
    }
    if (changed > Math.max(2, occupied * 0.06)) return false;
  }
  let totalBefore = 0,
    totalAfter = 0,
    maxLost = 0,
    maxAdded = 0,
    maxTile = 0;
  for (let top = 0; top < height; top += 8)
    for (let left = 0; left < width; left += 8) {
      let beforeError = 0,
        afterError = 0;
      const lost = [0, 0],
        added = [0, 0];
      for (let y = top; y < Math.min(top + 8, height); y++)
        for (let x = left; x < Math.min(left + 8, width); x++) {
          const i = (y * width + x) * 4;
          for (let c = 0; c < 3; c++) {
            beforeError += Math.abs(input[i + c] - before[i + c]);
            afterError += Math.abs(input[i + c] - after[i + c]);
          }

          const target = depth(input, i),
            oldInk = depth(before, i),
            newInk = depth(after, i);
          for (let k = 0; k < 2; k++) {
            const level = k === 0 ? 80 : 150;
            if ((oldInk >= level) === (newInk >= level)) continue;
            if (target >= level && newInk < level) lost[k]++;
            if (target < level && newInk >= level) added[k]++;
          }
        }
      maxLost = Math.max(maxLost, ...lost);
      maxAdded = Math.max(maxAdded, ...added);
      maxTile = Math.max(maxTile, afterError - beforeError);
      totalBefore += beforeError;
      totalAfter += afterError;
    }
  if (
    maxLost > 1 ||
    maxAdded > 10 ||
    maxTile > 64 * 3 * 18 ||
    totalAfter > totalBefore + width * height * 3 * 1.5
  )
    return false;
  for (const threshold of [80, 150]) {
    const inputShape = regions(input, before, width, height, threshold);
    if (
      regions(input, after, width, height, threshold).missing >
      inputShape.missing
    )
      return false;
    const oldShape = regions(before, input, width, height, threshold);
    const newShape = regions(after, input, width, height, threshold);
    if (newShape.missing > oldShape.missing) return false;
    for (const key of ["holes", "islands"] as const) {
      if (
        Math.abs(newShape[key] - inputShape[key]) >
        Math.abs(oldShape[key] - inputShape[key])
      )
        return false;
    }
  }
  return true;
}
