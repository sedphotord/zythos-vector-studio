// Joint constraints between repeated elements. Each circle is fitted on its own first; these
// passes then enforce what the instances have in common (radius, alignment, even pitch) so a
// row of dots reads as one pattern instead of as independent measurements.

export interface JointCircle {
  cx: number;
  cy: number;
  r: number;
  isHole: boolean;
}

export interface JointFitReport {
  radiusGroups: number;
  alignedGroups: number;
  pitchRows: number;
}

/** Single-link clusters on a sorted scalar, capped so a chain cannot drift past `maxSpread`. */
function clusterValues(values: number[], order: number[], gap: number, maxSpread: number): number[][] {
  const sorted = order.slice().sort((a, b) => values[a] - values[b]);
  const clusters: number[][] = [];
  let current: number[] = [];
  for (const index of sorted) {
    const first = current.length ? values[current[0]] : 0;
    if (current.length && (values[index] - values[current[current.length - 1]] > gap || values[index] - first > maxSpread)) {
      clusters.push(current);
      current = [];
    }
    current.push(index);
  }
  if (current.length) clusters.push(current);
  return clusters.filter(cluster => cluster.length > 1);
}

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

/**
 * Harmonise circles in place. `unit` is the size of one source pixel in the same coordinates as the
 * circles; all tolerances scale with it so the same rules hold for small and large inputs.
 */
export function harmonizeCircles(circles: JointCircle[], unit = 1): JointFitReport {
  const report: JointFitReport = { radiusGroups: 0, alignedGroups: 0, pitchRows: 0 };
  if (circles.length < 2) return report;
  const all = circles.map((_, i) => i);

  // 1. Equal radii (solid discs and counters separately: a hole is not the same measurement).
  for (const hole of [false, true]) {
    const members = all.filter(i => circles[i].isHole === hole);
    const radii = circles.map(c => c.r);
    const tol = Math.max(0.4 * unit, 0.04 * Math.max(...members.map(i => radii[i]), 0));
    for (const cluster of clusterValues(radii, members, tol, tol * 2)) {
      const shared = mean(cluster.map(i => circles[i].r));
      for (const i of cluster) circles[i].r = shared;
      report.radiusGroups++;
    }
  }

  // 2. Shared axes: circles whose centres agree on x or y land on exactly the same coordinate.
  const alignTol = 0.75 * unit;
  for (const key of ['cx', 'cy'] as const) {
    const values = circles.map(c => c[key]);
    for (const cluster of clusterValues(values, all, alignTol, alignTol * 2)) {
      const shared = mean(cluster.map(i => circles[i][key]));
      for (const i of cluster) circles[i][key] = shared;
      report.alignedGroups++;
    }
  }

  // 3. Even pitch: three or more equal discs on one axis with near-regular gaps become exactly regular.
  for (const [along, across] of [['cx', 'cy'], ['cy', 'cx']] as const) {
    const rows = new Map<number, number[]>();
    for (const i of all) {
      const key = Math.round(circles[i][across] * 1000);
      const row = rows.get(key);
      if (row) row.push(i); else rows.set(key, [i]);
    }
    for (const row of rows.values()) {
      if (row.length < 3) continue;
      const equal = row.every(i => !circles[i].isHole && Math.abs(circles[i].r - circles[row[0]].r) < 1e-6);
      if (!equal) continue;
      const ordered = row.slice().sort((a, b) => circles[a][along] - circles[b][along]);
      const gaps = ordered.slice(1).map((id, k) => circles[id][along] - circles[ordered[k]][along]);
      const pitch = mean(gaps);
      if (pitch <= circles[ordered[0]].r * 2 * 0.98) continue; // overlapping rows are not a dot pattern
      const spread = Math.max(...gaps.map(g => Math.abs(g - pitch)));
      if (spread > Math.max(0.12 * pitch, 1.5 * unit)) continue;
      // Least-squares line through (index, position): keeps the row's centre of mass in place.
      const n = ordered.length, mid = (n - 1) / 2;
      const origin = mean(ordered.map(i => circles[i][along]));
      for (let k = 0; k < n; k++) circles[ordered[k]][along] = origin + (k - mid) * pitch;
      report.pitchRows++;
    }
  }
  return report;
}
