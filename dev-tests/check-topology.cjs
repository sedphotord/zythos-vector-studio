const assert = require('node:assert/strict');
const { Module } = require('node:module');
const { buildSync } = require('esbuild');
const bundle = buildSync({ entryPoints: ['src/engine/coverageTopology.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
const mod = new Module('coverage-topology-test');
mod._compile(bundle.outputFiles[0].text, 'coverage-topology-test.cjs');
const { coverageStructure, preservesCoverageTopology } = mod.exports;
const w = 32, h = 24;
function mark(rects) {
  const data = new Float32Array(w * h);
  for (const [x0, y0, x1, y1] of rects)
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data[y * w + x] = 1;
  return data;
}
const pieces = mark([[3, 3, 10, 19], [16, 3, 23, 19]]);
const joined = pieces.slice();
for (let x = 10; x < 16; x++) for (let y = 9; y < 13; y++) joined[y * w + x] = 1;
assert.deepEqual(coverageStructure(pieces, w, h, .5), { components: 2, holes: 0 });
assert.equal(preservesCoverageTopology(pieces, joined, w, h), false, 'joining letters must be rejected');
assert.equal(preservesCoverageTopology(joined, pieces, w, h), false, 'splitting a stroke must be rejected');
const ring = mark([[3, 3, 23, 20]]);
for (let y = 8; y < 15; y++) for (let x = 8; x < 18; x++) ring[y * w + x] = 0;
assert.deepEqual(coverageStructure(ring, w, h, .5), { components: 1, holes: 1 });
const closed = mark([[3, 3, 23, 20]]);
assert.equal(preservesCoverageTopology(ring, closed, w, h), false, 'closing a counter must be rejected');
const shifted = mark([[4, 3, 11, 19], [17, 3, 24, 19]]);
assert.equal(preservesCoverageTopology(pieces, shifted, w, h), true, 'a contour correction may preserve structure');
const uncertain = pieces.slice();
for (let x = 10; x < 16; x++) for (let y = 9; y < 13; y++) uncertain[y * w + x] = .45;
assert.equal(preservesCoverageTopology(uncertain, shifted, w, h), true, 'ambiguous raster structure is not a confident veto');
console.log('Verified: separated pieces, joined strokes, enclosed counters, permissible shifts and ambiguous input.');
