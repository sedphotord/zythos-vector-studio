interface Structure { components: number; holes: number }

// Foreground uses 8-connectivity; its complementary background uses 4-connectivity.
// This avoids counting two diagonal ink pixels as separate pieces and a hole at once.
export function coverageStructure(coverage: Float32Array, width: number, height: number, threshold: number): Structure {
  const seen = new Uint8Array(coverage.length);
  const queue = new Int32Array(coverage.length);
  let components = 0, holes = 0;
  for (let start = 0; start < coverage.length; start++) {
    if (seen[start]) continue;
    const ink = coverage[start] >= threshold;
    let head = 0, tail = 1, area = 0, exterior = false;
    queue[0] = start;
    seen[start] = 1;
    while (head < tail) {
      const at = queue[head++], x = at % width, y = Math.floor(at / width);
      area++;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) exterior = true;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx === 0 && dy === 0) || (!ink && dx !== 0 && dy !== 0)) continue;
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
          const next = at + dy * width + dx;
          if (seen[next] || (coverage[next] >= threshold) !== ink) continue;
          seen[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    // At the model's 2x grid, four pixels represent one original pixel.
    if (area < 4) continue;
    if (ink) components++;
    else if (!exterior) holes++;
  }
  return { components, holes };
}

/** Reject a neural edit only when the raster provides stable structural evidence. */
export function preservesCoverageTopology(input: Float32Array, candidate: Float32Array, width: number, height: number): boolean {
  const thresholds = [0.35, 0.5, 0.65];
  const before = thresholds.map(threshold => coverageStructure(input, width, height, threshold));
  const stable = before.every(shape => shape.components === before[0].components && shape.holes === before[0].holes);
  if (!stable) return true; // An ambiguous raster cannot establish the intended topology.
  // Judge the candidate at the tracer's actual 0.5 boundary. Requiring its
  // antialiased fringe to keep identical counts would veto harmless edge edits.
  const after = coverageStructure(candidate, width, height, 0.5);
  return after.components === before[0].components && after.holes === before[0].holes;
}
