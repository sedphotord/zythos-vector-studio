// Benchmark a candidate using the same browser-side convolution and tracer.
const { createRequire, Module } = require('node:module');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { build } = require('esbuild');

const [cache, candidate] = process.argv.slice(2, 4).map(path => resolve(path));
const colorExperiment = process.argv[4] === '--color';
const requireBench = createRequire(join(cache, 'package.json'));
const { createCanvas, loadImage } = requireBench('@napi-rs/canvas');
const { Resvg } = requireBench('@resvg/resvg-js');
const fixtures = colorExperiment ? candidate : join(__dirname, 'brands');
global.OffscreenCanvas = function (width, height) { return createCanvas(width, height); };

async function loadEngine(weightPath) {
  const plugins = weightPath ? [{
    name: 'candidate-coverage-weights',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/coverageWeights\.json$/ }, () => ({ path: weightPath }));
    },
  }] : [];
  const result = await build({ entryPoints: [resolve(__dirname, '../../src/engine/vectorizer.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false, plugins });
  const engine = new Module('coverage-benchmark');
  engine._compile(result.outputFiles[0].text, 'coverage-benchmark.cjs');
  return engine.exports;
}

async function fixture(name) {
  const image = await loadImage(join(fixtures, name + '.png'));
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  return canvas;
}

function benchmark(engine, input, target, width) {
  const result = engine.vectorizeSourceCanvas(input, {
    presetId: 'logo', colorCount: 0, curveSmoothing: 70, pathPrecision: colorExperiment ? 8 : 6, minArea: 8,
    cornerAngle: 50, preBlur: 0, removeBg: true, antiGap: true, monochromeMode: false, coverageRefinement: !colorExperiment,
  });
  const drawing = new Resvg(result.svgString, { background: 'white', fitTo: { mode: 'width', value: width },
    font: { loadSystemFonts: false } }).render();
  const raster = drawing.pixels;
  let error = 0;
  for (let i = 0; i < target.length; i += 4) {
    for (let channel = 0; channel < 3; channel++) error += Math.abs(target[i + channel] - raster[i + channel]);
  }
  return { mae: error / (target.length / 4 * 3), nodes: result.stats.totalNodes, refined: result.stats.coverageRefined };
}

async function main() {
  const activeEngine = await loadEngine();
  if (colorExperiment) {
    const cases = JSON.parse(readFileSync(join(fixtures, 'cases.json'), 'utf8'));
    for (const { brand, size } of cases) {
      const target = await fixture(brand + '_gt');
      const pixels = target.getContext('2d').getImageData(0, 0, target.width, target.height).data;
      const row = { brand, size };
      for (const [key, suffix] of [['original', ''], ['bicubic', 'bicubic'], ['model', 'model']]) {
        row[key] = benchmark(activeEngine, await fixture(brand + '_' + size + suffix), pixels, target.width);
      }
      console.log(JSON.stringify(row));
    }
    return;
  }
  const candidateEngine = await loadEngine(candidate);
  const { names } = JSON.parse(readFileSync(join(fixtures, 'brands.json'), 'utf8'));
  const cases = [];
  for (const name of names) {
    const target = await fixture(name + '_gt');
    const pixels = target.getContext('2d').getImageData(0, 0, target.width, target.height).data;
    for (const size of [48, 80]) {
      const input = await fixture(name + '_' + size);
      cases.push({ name, size, active: benchmark(activeEngine, input, pixels, target.width),
        candidate: benchmark(candidateEngine, input, pixels, target.width) });
    }
  }
  const average = (key, field) => cases.reduce((sum, row) => sum + row[key][field], 0) / cases.length;
  process.stdout.write(JSON.stringify({ summary: {
    activeMae: average('active', 'mae'), candidateMae: average('candidate', 'mae'),
    activeNodes: average('active', 'nodes'), candidateNodes: average('candidate', 'nodes'),
    improved: cases.filter(({ active, candidate }) => candidate.mae < active.mae).length,
    verifiedCases: cases.filter(({ active, candidate }) => active.refined && candidate.refined).length,
  }, cases }, null, 2) + '\n');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
