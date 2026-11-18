// node dev-tests/edge-training/compare_candidates.cjs <experiment-directory>
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const folder = resolve(process.argv[2]);
const active = JSON.parse(fs.readFileSync(join(__dirname, 'structure-current.json')));
const stable = row => row.topology.every(t => t.reference.components === t.svg.components && t.reference.holes === t.svg.holes);
const rows = [];
for (const name of ['conservative', 'balanced', 'structure']) {
  const result = JSON.parse(fs.readFileSync(join(folder, name, 'svg-metrics.json')));
  const previous = active.summary.find(row => row.refinement), candidate = result.summary.find(row => row.refinement);
  const regressions = [], lostStructures = [];
  for (const baseline of active.rows.filter(row => row.refinement)) {
    const row = result.rows.find(r => r.name === baseline.name && r.size === baseline.size && r.refinement);
    if (!row) throw new Error('missing SVG case');
    if (row.mae > baseline.mae + .15) regressions.push({ name: row.name, size: row.size, before: baseline.mae, after: row.mae });
    if (stable(baseline) && !stable(row)) lostStructures.push({ name: row.name, size: row.size });
  }
  const reasons = [];
  if (candidate.meanMae > previous.meanMae * .995) reasons.push('less than 0.5% mean fidelity improvement');
  if (candidate.meanNodes > previous.meanNodes) reasons.push('more mean nodes');
  if (regressions.length) reasons.push('individual fidelity regressions');
  if (lostStructures.length || candidate.stableReferenceTopology < previous.stableReferenceTopology) reasons.push('previously correct structures lost');
  rows.push({ name, active: previous, candidate, regressions, lostStructures, eligible: reasons.length === 0, reasons });
}
fs.writeFileSync(join(folder, 'svg-comparison.json'), JSON.stringify(rows, null, 2)+'\n');
console.log(JSON.stringify(rows, null, 2));
