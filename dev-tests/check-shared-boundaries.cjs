// node dev-tests/check-shared-boundaries.cjs
// Touching flat fills of any colour should share one fitted interface instead of two traced edges.
const assert = require('node:assert/strict');
const { createRequire, Module } = require('node:module');
const { resolve } = require('node:path');
const { build } = require('esbuild');
const root = resolve(__dirname, '..');
const cache = createRequire(root + '/package.json');
const { createCanvas } = cache('@napi-rs/canvas');
const { Resvg } = cache('@resvg/resvg-js');
global.OffscreenCanvas = function (w, h) { return createCanvas(w, h); };
const { edgeMetrics } = require('./edge-metrics.cjs');
const S = 360;

const scenes = {
  // Four sectors around a ring: every interface is a straight radius or a circle arc.
  sectors(g) {
    ['#d6322b', '#1f6fd1', '#f2b705', '#2a9d4b'].forEach((c, i) => {
      g.fillStyle = c; g.beginPath(); g.moveTo(180, 180);
      g.arc(180, 180, 140, i * Math.PI / 2, (i + 1) * Math.PI / 2); g.closePath(); g.fill();
    });
    g.fillStyle = '#fff'; g.beginPath(); g.arc(180, 180, 40, 0, 7); g.fill();
  },
  // Overlapping discs meeting in a third colour (three fills touch along curved seams).
  lens(g) {
    g.fillStyle = '#e8362d'; g.beginPath(); g.arc(140, 180, 100, 0, 7); g.fill();
    g.fillStyle = '#f5a31a'; g.beginPath(); g.arc(220, 180, 100, 0, 7); g.fill();
    g.save(); g.beginPath(); g.arc(140, 180, 100, 0, 7); g.clip();
    g.fillStyle = '#7a1f13'; g.beginPath(); g.arc(220, 180, 100, 0, 7); g.fill(); g.restore();
  },
  // Rectilinear stack of three bands with a rounded cap: corners and straight seams.
  bands(g) {
    g.fillStyle = '#1b3a8a'; g.fillRect(60, 60, 240, 80);
    g.fillStyle = '#e4572e'; g.fillRect(60, 140, 240, 80);
    g.fillStyle = '#17bebb'; g.beginPath(); g.moveTo(60, 220); g.lineTo(300, 220); g.lineTo(300, 260);
    g.arc(260, 260, 40, 0, Math.PI / 2); g.lineTo(60, 300); g.closePath(); g.fill();
  },
};

(async () => {
  const bundle = await build({ absWorkingDir: root, entryPoints: ['src/engine/vectorizer.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
  const mod = new Module('shared-boundaries'); mod._compile(bundle.outputFiles[0].text, 'shared-boundaries.cjs');
  const { vectorizeSourceCanvas } = mod.exports;
  for (const [name, draw] of Object.entries(scenes)) {
    const src = createCanvas(S, S), g = src.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, S, S); draw(g);
    const ref = g.getImageData(0, 0, S, S).data;
    const run = general => {
      const r = vectorizeSourceCanvas(src, { presetId: 'logo', colorCount: 0, curveSmoothing: 70, pathPrecision: 6, minArea: 8, cornerAngle: 50,
        preBlur: 0, removeBg: true, antiGap: false, monochromeMode: false, coverageRefinement: false, localProcessing: true, generalSharedBoundaries: general });
      const px = new Resvg(r.svgString, { background: 'white', fitTo: { mode: 'width', value: S } }).render().pixels;
      let error = 0; for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) error += Math.abs(px[i + c] - ref[i + c]);
      return { shared: r.stats.sharedRegionCount, nodes: r.stats.totalNodes, mae: error / (S * S * 3), edge: edgeMetrics(ref, px, S, S, 160), svg: r.svgString };
    };
    const off = run(false), on = run(true);
    const budget = { sectors: { nodes: 40, mae: 0.2, chamfer: 0.15 }, lens: { nodes: 90, mae: 0.3, chamfer: 1.0 }, bands: { nodes: 24, mae: 0.1, chamfer: 0.05 } }[name];
    assert.ok(on.shared >= 1 && off.shared === 0, `${name}: general mode must share the touching fills`);
    assert.ok(on.nodes <= budget.nodes, `${name}: ${on.nodes} nodes exceed ${budget.nodes}`);
    assert.ok(on.mae <= budget.mae, `${name}: image error ${on.mae} exceeds ${budget.mae}`);
    assert.ok(on.edge.chamfer <= budget.chamfer, `${name}: Chamfer ${on.edge.chamfer} exceeds ${budget.chamfer}`);
    assert.ok(on.edge.chamfer <= off.edge.chamfer + 0.01, `${name}: shared fit moved edges away from the reference`);
    console.log(name, 'off', off.shared, off.nodes, off.mae.toFixed(3), off.edge.chamfer.toFixed(3), '| on', on.shared, on.nodes, on.mae.toFixed(3), on.edge.chamfer.toFixed(3));
  }
  console.log('Touching fills of any colour share fitted interfaces within error, node and edge budgets.');
})().catch(e => { console.error(e); process.exitCode = 1; });
