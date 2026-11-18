// node dev-tests/check-joint-repeats.cjs
// Repeated dots must come out with one radius, shared axes and an even pitch.
const assert = require('node:assert/strict');
const { createRequire, Module } = require('node:module');
const { resolve } = require('node:path');
const { build } = require('esbuild');
const root = resolve(__dirname, '..');
const cache = createRequire(root + '/package.json');
const { createCanvas } = cache('@napi-rs/canvas');
global.OffscreenCanvas = function (w, h) { return createCanvas(w, h); };

const std = values => { const m = values.reduce((a, b) => a + b, 0) / values.length; return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / values.length); };

(async () => {
  const bundle = await build({ absWorkingDir: root, entryPoints: ['src/engine/vectorizer.ts', 'src/engine/jointFit.ts'], outdir: 'out', bundle: true, platform: 'node', format: 'cjs', write: false });
  const load = name => { const file = bundle.outputFiles.find(f => f.path.endsWith(name)); const m = new Module(name); m._compile(file.text, name); return m.exports; };
  const { vectorizeSourceCanvas } = load('vectorizer.js'), { harmonizeCircles } = load('jointFit.js');

  // Unit rules on hand-made measurements.
  const dots = [0, 1, 2, 3, 4].map(i => ({ cx: 50 + i * 20 + (i % 2 ? 0.4 : -0.3), cy: 100 + (i % 3) * 0.3, r: 6 + (i % 2) * 0.2, isHole: false }));
  const report = harmonizeCircles(dots, 1);
  assert.ok(report.radiusGroups === 1 && report.alignedGroups >= 1 && report.pitchRows === 1, JSON.stringify(report));
  assert.equal(new Set(dots.map(d => d.r)).size, 1);
  assert.equal(new Set(dots.map(d => d.cy)).size, 1);
  const gaps = dots.slice(1).map((d, i) => d.cx - dots[i].cx);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) < 1e-9, 'pitch is not even');
  const ring = [{ cx: 10, cy: 10, r: 8, isHole: false }, { cx: 10, cy: 10, r: 4, isHole: true }];
  harmonizeCircles(ring, 1);
  assert.deepEqual(ring.map(c => c.r), [8, 4], 'a counter must not be merged with a disc');
  const apart = [{ cx: 10, cy: 10, r: 5, isHole: false }, { cx: 40, cy: 10.4, r: 8, isHole: false }, { cx: 75, cy: 10, r: 5, isHole: false }];
  harmonizeCircles(apart, 1);
  assert.equal(apart[1].r, 8, 'different radii stay different');

  // End to end: a jittered row of dots rendered with antialiasing.
  const S = 400, src = createCanvas(S, S), g = src.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, S, S); g.fillStyle = '#1b3a8a';
  const jitter = [0.35, -0.3, 0.2, -0.4, 0.3, -0.2];
  for (let i = 0; i < 6; i++) { g.beginPath(); g.arc(60 + i * 56 + jitter[i], 200 + jitter[(i + 2) % 6] * 0.8, 14 + jitter[(i + 1) % 6] * 0.5, 0, 7); g.fill(); }
  const run = joint => vectorizeSourceCanvas(src, { presetId: 'logo', colorCount: 0, curveSmoothing: 70, pathPrecision: 6, minArea: 8, cornerAngle: 50,
    preBlur: 0, removeBg: true, antiGap: false, monochromeMode: false, coverageRefinement: false, localProcessing: true, jointRepeats: joint });
  const circles = result => result.layers.flatMap(l => l.circles ?? []);
  const off = circles(run(false)), on = circles(run(true));
  assert.equal(on.length, 6, 'expected six circles, got ' + on.length);
  assert.equal(off.length, 6);
  const spread = c => ({ r: std(c.map(x => x.r)), y: std(c.map(x => x.cy)), pitch: std(c.slice().sort((a, b) => a.cx - b.cx).slice(1).map((x, i, a) => x.cx - (i ? a[i - 1].cx : c.slice().sort((p, q) => p.cx - q.cx)[0].cx))) });
  const a = spread(off), b = spread(on);
  console.log('radius sd', a.r.toFixed(3), '->', b.r.toFixed(3), '| row y sd', a.y.toFixed(3), '->', b.y.toFixed(3), '| pitch sd', a.pitch.toFixed(3), '->', b.pitch.toFixed(3));
  assert.ok(b.r < 1e-6 && b.y < 1e-6 && b.pitch < 1e-6, 'repeated dots are not exactly regular');
  console.log('Repeated circles share radius, axis and pitch without merging unlike elements.');
})().catch(e => { console.error(e); process.exitCode = 1; });
