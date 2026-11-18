const assert = require('node:assert/strict');
const { edgeMetrics } = require('./edge-metrics.cjs');

const W = 40, H = 40;
function square(x0, y0, x1, y1) {
  const px = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = (y * W + x) * 4; px[p] = px[p + 1] = px[p + 2] = 0; }
  return px;
}
const near = (value, expected, eps, label) => assert.ok(Math.abs(value - expected) <= eps, `${label}: ${value} != ${expected}`);

const same = edgeMetrics(square(10, 10, 30, 30), square(10, 10, 30, 30), W, H, 128);
assert.equal(same.chamfer, 0); assert.equal(same.hausdorff, 0); assert.equal(same.fScore, 1);
assert.equal(same.iou, 1); assert.equal(same.lengthRatio, 1);

// A square shifted by 3 px: every edge point is off by at most 3 (corners by ~4.2) and F-score at 1.5 px drops.
const shifted = edgeMetrics(square(10, 10, 30, 30), square(13, 10, 33, 30), W, H, 128);
assert.ok(shifted.chamfer > 0 && shifted.hausdorff >= 3 && shifted.hausdorff < 5, 'shift hausdorff ' + shifted.hausdorff);
assert.ok(shifted.fScore < same.fScore && shifted.iou < 1);

// A lost small dot barely changes IoU but is caught by Hausdorff.
const ref = square(5, 5, 25, 25); for (let y = 33; y < 36; y++) for (let x = 33; x < 36; x++) { const p = (y * W + x) * 4; ref[p] = ref[p + 1] = ref[p + 2] = 0; }
const lost = edgeMetrics(ref, square(5, 5, 25, 25), W, H, 128);
assert.ok(lost.iou > 0.97 && lost.hausdorff > 10, `lost dot: iou ${lost.iou} hausdorff ${lost.hausdorff}`);

// Ink on one side only is penalised with the grid diagonal instead of hiding the failure.
const empty = edgeMetrics(square(10, 10, 30, 30), new Uint8ClampedArray(W * H * 4).fill(255), W, H, 128);
near(empty.hausdorff, Math.hypot(W, H), 1e-9, 'empty candidate'); assert.equal(empty.fScore, 0);
console.log('Edge metrics (Chamfer, Hausdorff, F-score, IoU, contour length) behave as specified.');
