// Pure raster metrics comparing a reference and a rendered result on the same grid.
// Boundaries are the 4-connected edge pixels of a binary ink mask; distances are in pixels.

function inkMask(pixels, width, height, threshold) {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const p = i * 4;
    mask[i] = (pixels[p] + pixels[p + 1] + pixels[p + 2]) / 3 < threshold ? 1 : 0;
  }
  return mask;
}

// Pixels of the mask that touch the opposite value (the image border counts as background).
function boundary(mask, width, height) {
  const points = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (!mask[at]) continue;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1 ||
        !mask[at - 1] || !mask[at + 1] || !mask[at - width] || !mask[at + width]) points.push(x, y);
    }
  }
  return Float64Array.from(points);
}

// Distance from every point of `from` to its nearest point of `to` (flat x,y arrays).
function nearest(from, to) {
  const out = new Float64Array(from.length / 2);
  for (let i = 0; i < out.length; i++) {
    let best = Infinity;
    for (let j = 0; j < to.length; j += 2) {
      const dx = from[i * 2] - to[j], dy = from[i * 2 + 1] - to[j + 1];
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
    out[i] = Math.sqrt(best);
  }
  return out;
}
const mean = values => values.reduce((sum, v) => sum + v, 0) / values.length;
function percentile(values, q) {
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1) + 0.5))];
}

// reference/candidate: RGBA pixel arrays. Returns null-safe numbers; when only one side has ink the
// distances are Infinity-free: they fall back to the grid diagonal so the case is penalised, not hidden.
function edgeMetrics(reference, candidate, width, height, threshold, tolerance = 1.5) {
  const a = inkMask(reference, width, height, threshold), b = inkMask(candidate, width, height, threshold);
  const ea = boundary(a, width, height), eb = boundary(b, width, height);
  const diagonal = Math.hypot(width, height);
  let inter = 0, union = 0;
  for (let i = 0; i < a.length; i++) { inter += a[i] & b[i]; union += a[i] | b[i]; }
  const iou = union ? inter / union : 1;
  const na = ea.length / 2, nb = eb.length / 2;
  if (!na && !nb) return { chamfer: 0, hausdorff: 0, hausdorff95: 0, precision: 1, recall: 1, fScore: 1, iou, lengthRatio: 1 };
  if (!na || !nb) return { chamfer: diagonal, hausdorff: diagonal, hausdorff95: diagonal, precision: 0, recall: 0, fScore: 0, iou, lengthRatio: na ? 0 : Infinity };
  const toRef = nearest(eb, ea), toCand = nearest(ea, eb); // candidate->reference, reference->candidate
  const precision = toRef.filter(d => d <= tolerance).length / toRef.length;
  const recall = toCand.filter(d => d <= tolerance).length / toCand.length;
  const both = new Float64Array(toRef.length + toCand.length);
  both.set(toRef); both.set(toCand, toRef.length);
  return {
    chamfer: (mean(toRef) + mean(toCand)) / 2,
    hausdorff: Math.max(Math.max(...toRef), Math.max(...toCand)),
    hausdorff95: percentile(both, 0.95),
    precision, recall,
    fScore: precision + recall ? 2 * precision * recall / (precision + recall) : 0,
    iou,
    // Continuity proxy: edge-pixel count of the result relative to the reference (1 = same contour length).
    lengthRatio: nb / na,
  };
}

module.exports = { inkMask, boundary, edgeMetrics };
