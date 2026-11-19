// node dev-tests/benchmark-structure.cjs <native-dependencies-cache> [output.json] [candidate-weights.json] [--classic]
// Reference, degraded raster and rendered SVG are measured on the same 192px grid.
const fs = require('node:fs');
const { createRequire, Module } = require('node:module');
const { resolve, join } = require('node:path');
const { build } = require('esbuild');
const cache = createRequire(join(resolve(process.argv[2] || '.'), 'package.json'));
const { createCanvas, loadImage, ImageData } = cache('@napi-rs/canvas');
const { Resvg } = cache('@resvg/resvg-js');
global.OffscreenCanvas = function (w, h) { return createCanvas(w, h); };
const { edgeMetrics } = require('./edge-metrics.cjs');
const fixtures = join(__dirname, 'edge-training/brands');

function structure(pixels, width, height, threshold) {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const p = i * 4;
    mask[i] = (pixels[p] + pixels[p + 1] + pixels[p + 2]) / 3 < threshold ? 1 : 0;
  }
  const seen = new Uint8Array(mask.length), queue = new Int32Array(mask.length);
  let components = 0, holes = 0;
  for (let start = 0; start < mask.length; start++) {
    if (seen[start]) continue;
    let count = 0, head = 0, tail = 1, border = false;
    const value = mask[start];
    queue[0] = start; seen[start] = 1;
    while (head < tail) {
      const at = queue[head++], x = at % width, y = Math.floor(at / width);
      count++;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) border = true;
      for (const next of [x > 0 ? at - 1 : -1, x + 1 < width ? at + 1 : -1,
        y > 0 ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && !seen[next] && mask[next] === value) {
          seen[next] = 1; queue[tail++] = next;
        }
      }
    }
    // Ignore isolated antialias specks, but retain small counters and dots.
    if (value && count >= 8) components++;
    if (!value && !border && count >= 4) holes++;
  }
  return { components, holes };
}
async function canvas(name) {
  const image = await loadImage(join(fixtures, name + '.png'));
  const out = createCanvas(image.width, image.height);
  out.getContext('2d').drawImage(image, 0, 0);
  return out;
}
function pixels(source) {
  const out = createCanvas(192, 192), ctx = out.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 192, 192);
  ctx.drawImage(source, 0, 0, 192, 192);
  return ctx.getImageData(0, 0, 192, 192).data;
}
async function main() {
  const weights = process.argv[4] && !process.argv[4].startsWith('--') ? resolve(process.argv[4]) : null;
  const plugins = weights ? [{ name: 'evaluate-candidate-weights', setup(builder) {
    builder.onResolve({ filter: /^\.{1,2}\/coverageWeights\.json$/ }, () => ({ path: weights }));
  } }] : [];
  const engine = process.argv.includes('--classic') ? 'src/engine/classic/vectorizer.ts' : 'src/engine/vectorizer.ts';
  const bundle = await build({ entryPoints: [engine], bundle: true,
    platform: 'node', format: 'cjs', write: false, plugins });
  const mod = new Module('structure-benchmark');
  mod._compile(bundle.outputFiles[0].text, 'structure-benchmark.cjs');
  const { vectorizeSourceCanvas } = mod.exports;
  const { names } = JSON.parse(fs.readFileSync(join(fixtures, 'brands.json')));
  const proof = createCanvas(1152, 72 + names.length * 172), ctx = proof.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(0, 0, proof.width, proof.height);
  ctx.fillStyle = '#18314a'; ctx.font = 'bold 17px Arial';
  ['Reference', 'Input 48 px', 'SVG 48 px', 'Nodes 48 px', 'SVG 80 px', 'Nodes 80 px'].forEach((label, i) => ctx.fillText(label, i * 192 + 12, 24));
  const rows = [];
  for (const [index, name] of names.entries()) {
    const target = pixels(await canvas(name + '_gt'));
    const y = 72 + index * 172;
    ctx.font = '14px Arial'; ctx.fillStyle = '#18314a'; ctx.fillText(name, 12, y - 4);
    const drawPixels = (data, col) => {
      const tile = createCanvas(192, 192);
      tile.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data), 192, 192), 0, 0);
      ctx.drawImage(tile, col * 192 + 16, y, 160, 160);
    };
    drawPixels(target, 0);
    for (const size of [32, 48, 80]) {
      const input = await canvas(name + '_' + size), raster = pixels(input);
      for (const refinement of [false, true]) {
        const result = vectorizeSourceCanvas(input, { presetId: 'logo', colorCount: 0,
          curveSmoothing: 70, pathPrecision: 6, minArea: 8, cornerAngle: 50, preBlur: 0,
          removeBg: true, antiGap: true, monochromeMode: false, coverageRefinement: refinement });
        const drawing = new Resvg(result.svgString, { background: 'white', fitTo: { mode: 'width', value: 192 },
          font: { loadSystemFonts: false } }).render().pixels;
        let error = 0;
        for (let p = 0; p < drawing.length; p += 4)
          for (let c = 0; c < 3; c++) error += Math.abs(target[p + c] - drawing[p + c]);
        const topology = [96, 160, 208].map(threshold => ({ threshold,
          reference: structure(target, 192, 192, threshold),
          input: structure(raster, 192, 192, threshold), svg: structure(drawing, 192, 192, threshold) }));
        const edges = [96, 160, 208].map(threshold => ({ threshold, ...edgeMetrics(target, drawing, 192, 192, threshold) }));
        rows.push({ name, size, refinement, refined: result.stats.coverageRefined, shared: result.stats.sharedRegionCount,
          mae: error / (192 * 192 * 3), nodes: result.stats.totalNodes, topology, edges });
        if (refinement && size !== 32) {
          if (size === 48) drawPixels(raster, 1);
          drawPixels(drawing, size === 48 ? 2 : 4);
          const col = size === 48 ? 3 : 5;
          const outline = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">` +
            result.wireframePaths.map(path => `<path d="${path}" fill="#5687ae" fill-opacity=".13" fill-rule="evenodd" stroke="#1469af" stroke-width="${size / 450}"/>`).join('') +
            result.nodes.map(node => `<circle cx="${node.x}" cy="${node.y}" r="${size / 220}" fill="#dc563f"/>`).join('') + '</svg>';
          drawPixels(new Resvg(outline, { background: 'white', fitTo: { mode: 'width', value: 192 } }).render().pixels, col);
        }
      }
    }
  }
  const summary = [false, true].map(refinement => {
    const cases = rows.filter(row => row.refinement === refinement);
    return { refinement, cases: cases.length, meanMae: cases.reduce((sum, row) => sum + row.mae, 0) / cases.length,
      meanNodes: cases.reduce((sum, row) => sum + row.nodes, 0) / cases.length,
      edge: Object.fromEntries(['chamfer', 'hausdorff95', 'fScore', 'iou'].map(key => [key,
        cases.reduce((sum, row) => sum + row.edges.reduce((s, e) => s + e[key], 0) / row.edges.length, 0) / cases.length])),
      stableReferenceTopology: cases.filter(row => row.topology.every(t =>
        t.reference.components === t.svg.components && t.reference.holes === t.svg.holes)).length,
      stableInputTopology: cases.filter(row => row.topology.every(t =>
        t.input.components === t.svg.components && t.input.holes === t.svg.holes)).length };
  });
  const output = { description: '10 held-out brands, three resolutions, three threshold levels. Counts are raster diagnostics, not proof of vector topology.', summary, rows };
  if (weights) output.weightsSha256 = require('node:crypto').createHash('sha256').update(fs.readFileSync(weights)).digest('hex');
  if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(output, null, 2) + '\n');
  if (process.argv[3]) fs.writeFileSync(process.argv[3].replace(/\.json$/, '') + '-nodes.png', proof.toBuffer('image/png'));
  console.log(JSON.stringify(summary, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
