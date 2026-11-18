const assert = require('node:assert/strict');
const fs = require('node:fs');
const baseline = JSON.parse(fs.readFileSync('dev-tests/edge-training/structure-baseline.json'));
const current = JSON.parse(fs.readFileSync(process.argv[2] || 'dev-tests/edge-training/structure-current.json'));
assert.equal(current.rows.length, baseline.rows.length, 'benchmark cases were dropped');
for (const previous of baseline.rows) {
  const row = current.rows.find(candidate => candidate.name === previous.name && candidate.size === previous.size && candidate.refinement === previous.refinement);
  assert.ok(row, 'missing ' + previous.name + '/' + previous.size);
  // A bounded simplification may change antialiasing, but not visibly shift a case.
  assert.ok(row.mae <= previous.mae + .15, `${row.name}/${row.size}: image error increased beyond the 0.15/255 budget`);
  const stable = previous.topology.every(t => t.reference.components === t.svg.components && t.reference.holes === t.svg.holes);
  if (stable) assert.ok(row.topology.every(t => t.reference.components === t.svg.components && t.reference.holes === t.svg.holes),
    `${row.name}/${row.size}: lost previously correct holes or components`);
}
for (const previous of baseline.summary) {
  const row = current.summary.find(candidate => candidate.refinement === previous.refinement);
  assert.equal(row.cases, previous.cases);
  assert.ok(row.meanMae <= previous.meanMae * 1.01, 'mean image error increased by more than 1%');
  assert.ok(row.meanNodes <= previous.meanNodes, 'mean node count increased');
}
console.log('All 60 SVG evaluations passed the fidelity, structure and node regression budgets.');
// Edge metrics have no stored baseline yet: guard the measured level (refined: F-score 0.927, Chamfer 0.53 px).
const refined = current.summary.find(row => row.refinement);
if (refined && refined.edge) {
  assert.ok(refined.edge.fScore >= 0.91, 'edge F-score (1.5 px) fell below 0.91');
  assert.ok(refined.edge.chamfer <= 0.6, 'mean Chamfer distance rose above 0.6 px');
}
