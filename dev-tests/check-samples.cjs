// Run with a cache containing @napi-rs/canvas and @resvg/resvg-js.
// node dev-tests/check-samples.cjs <cache-directory>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire, Module } = require('node:module');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { buildSync } = require('esbuild');

const cache = createRequire(join(resolve(process.argv[2] || '.'), 'package.json'));
const { createCanvas, ImageData } = cache('@napi-rs/canvas');
const { Resvg } = cache('@resvg/resvg-js');
global.document = { createElement: () => createCanvas(512, 512) };
global.OffscreenCanvas = function (width, height) { return createCanvas(width, height); };

function load(entry) {
  const output = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs' });
  const module = new Module(entry);
  module._compile(output.outputFiles[0].text, entry + '.cjs');
  return module.exports;
}

const { generateSampleRaster, SAMPLE_ARTWORKS, STUDIO_PRESETS } = load('src/engine/presets.ts');
const { vectorizeSourceCanvas } = load('src/engine/vectorizer.ts');
const { downloadPosition } = load('src/downloadPosition.ts');
const { exportToPdf, exportToEps, exportToDxf, exportToSvg } = load('src/engine/exporters.ts');
const outputDir = resolve(process.argv[2] || join(tmpdir(), 'zythos-verification'));
fs.mkdirSync(outputDir, { recursive: true });
const landmarks = {
  hummingbird: [[375, 144], [322, 155], [312, 155]],
  cupertino: [[256, 212], [256, 256], [376, 136]],
  botanical: [[182, 178], [168, 248], [186, 318], [330, 178], [344, 248], [326, 318], [256, 60]],
  badge: [[205, 200], [256, 125], [256, 160]],
};
const proofs = createCanvas(544, 1104);
const proof = proofs.getContext('2d');
proof.fillStyle = 'white';
proof.fillRect(0, 0, proofs.width, proofs.height);
for (const [row, sample] of SAMPLE_ARTWORKS.entries()) {
  const source = generateSampleRaster(sample.id);
  const params = STUDIO_PRESETS.find(preset => preset.id === sample.recommendedPreset);
  const svg = vectorizeSourceCanvas(source, { presetId: params.id, ...params.params });
  const pdf = exportToPdf(svg);
  const xref = Number(pdf.match(/startxref\n(\d+)/)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref', sample.id + ' has an invalid PDF index');
  const offsets = pdf.slice(xref).matchAll(/^(\d{10}) 00000 n /gm);
  for (const [index, offset] of [...offsets].entries())
    assert.ok(pdf.slice(Number(offset[1])).startsWith(`${index + 1} 0 obj`), 'PDF object offset is invalid');
  assert.equal((pdf.match(/^f\*$/gm) || []).length, svg.layers.filter(layer => layer.visible).length,
    'PDF must retain even-odd holes in every visible layer');
  const eps = exportToEps(svg), dxf = exportToDxf(svg);
  assert.ok(eps.startsWith('%!PS-Adobe-3.0 EPSF-3.0'));
  assert.equal((eps.match(/^eofill$/gm) || []).length, svg.layers.filter(layer => layer.visible).length);
  assert.ok(dxf.includes('\nLWPOLYLINE\n') && dxf.endsWith('0\nEOF\n'));
  fs.writeFileSync(join(outputDir, sample.id + '.pdf'), pdf);
  fs.writeFileSync(join(outputDir, sample.id + '.svg'), exportToSvg(svg, false));
  fs.writeFileSync(join(outputDir, sample.id + '-export.png'), new Resvg(exportToSvg(svg, false),
    { background: 'white', font: { loadSystemFonts: false } }).render().asPng());
  const rendered = new Resvg(svg.svgString, { background: 'white', font: { loadSystemFonts: false } }).render();
  if (params.params.removeBg) {
    const transparent = new Resvg(svg.svgString, { font: { loadSystemFonts: false } }).render().pixels;
    assert.equal(transparent[3], 0, sample.id + ' retained the exterior background');
  }
  const actual = rendered.pixels;
  const expected = source.getContext('2d').getImageData(0, 0, 512, 512).data;
  let error = 0;
  for (let p = 0; p < actual.length; p += 4) {
    for (let channel = 0; channel < 3; channel++) error += Math.abs(expected[p + channel] - actual[p + channel]);
  }
  const mae = error / (512 * 512 * 3);
  assert.ok(mae < 1, sample.id + ' changed its fills or geometry, MAE ' + mae);
  for (const [x, y] of landmarks[sample.id]) {
    const p = (y * 512 + x) * 4;
    for (let channel = 0; channel < 3; channel++) {
      assert.ok(Math.abs(expected[p + channel] - actual[p + channel]) < 15,
        sample.id + ' lost a detail at ' + x + ',' + y);
    }
  }
  // Exercise the checkbox's opposite state as well as the recommended preset.
  // This catches pale retained fills stealing the dark beak/pupil when removing white.
  const alternate = vectorizeSourceCanvas(source, { presetId: params.id, ...params.params,
    removeBg: !params.params.removeBg });
  const alternatePixels = new Resvg(alternate.svgString, { background: 'white' }).render().pixels;
  const alternateAlpha = new Resvg(alternate.svgString).render().pixels[3];
  if (sample.id === 'hummingbird') {
    const transparent = new Resvg(alternate.svgString).render().pixels;
    assert.equal(transparent[(155 * 512 + 312) * 4 + 3], 255, 'background removal erased the white eye ring');
  }
  assert.equal(alternateAlpha, params.params.removeBg ? 255 : 0, sample.id + ' has incorrect exterior transparency');
  let alternateError = 0;
  for (let p = 0; p < alternatePixels.length; p += 4)
    for (let c = 0; c < 3; c++) alternateError += Math.abs(expected[p + c] - alternatePixels[p + c]);
  assert.ok(alternateError / (512 * 512 * 3) < 1, sample.id + ' changed when toggling background removal');
  for (const [x, y] of landmarks[sample.id]) {
    const p = (y * 512 + x) * 4;
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(expected[p + c] - alternatePixels[p + c]) < 15,
      sample.id + ' lost a detail when toggling background removal at ' + x + ',' + y);
  }
  const vector = createCanvas(512, 512);
  vector.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(actual), 512, 512), 0, 0);
  const y = row * 276;
  proof.fillStyle = '#1d1d1f';
  proof.font = '16px Arial';
  proof.fillText(sample.name + ' · Original / SVG', 16, y + 20);
  proof.drawImage(source, 0, y + 28, 256, 256);
  proof.drawImage(vector, 268, y + 28, 256, 256);
  console.log(sample.id + ' preserved its details, MAE ' + mae.toFixed(3));
}
fs.writeFileSync(join(outputDir, 'samples-verified.png'), proofs.toBuffer('image/png'));

// Uploaded illustrations also take the restoration path, unlike native 512px samples.
for (const size of [256, 768, 960]) {
  const input = createCanvas(size, size);
  input.getContext('2d').drawImage(generateSampleRaster('hummingbird'), 0, 0, size, size);
  const params = STUDIO_PRESETS.find(preset => preset.id === 'illustration');
  const result = vectorizeSourceCanvas(input, { presetId: params.id, ...params.params, removeBg: true });
  const rendered = new Resvg(result.svgString, { fitTo: { mode: 'width', value: 512 } }).render();
  const rgba = (x, y) => [...rendered.pixels.slice((y * 512 + x) * 4, (y * 512 + x) * 4 + 4)];
  assert.equal(rgba(0, 0)[3], 0);
  for (const [x, y] of [[375, 144], [322, 155]]) {
    const ink = rgba(x, y);
    assert.ok(Math.max(...ink.slice(0, 3)) < 70 && ink[3] === 255, `restored ${size}px illustration lost dark detail`);
  }
  const iris = rgba(312, 155);
  assert.ok(Math.min(...iris.slice(0, 3)) > 240 && iris[3] === 255, `restored ${size}px illustration lost its white eye ring`);
  console.log(`Background removal preserved beak, pupil and white eye ring at ${size}px.`);
}

let placements = 0;
// Changing regional processing on the same source revision must invalidate the
// quantized-stage cache. The selected logo keeps native resolution and its hole.
const regionalSource = createCanvas(640,256), regionalContext = regionalSource.getContext('2d');
regionalContext.fillStyle='white'; regionalContext.fillRect(0,0,640,256);
regionalContext.fillStyle='#1268b4'; regionalContext.beginPath(); regionalContext.arc(150,128,85,0,Math.PI*2); regionalContext.fill();
regionalContext.fillStyle='white'; regionalContext.beginPath(); regionalContext.arc(150,128,40,0,Math.PI*2); regionalContext.fill();
regionalContext.fillStyle='#242424'; regionalContext.fillRect(340,60,160,136);
const regionPreset = STUDIO_PRESETS.find(preset=>preset.id==='logo');
const regionParams = {presetId:'logo',...regionPreset.params};
const complete = vectorizeSourceCanvas(regionalSource,regionParams,91);
const regional = vectorizeSourceCanvas(regionalSource,{...regionParams,localProcessing:true},91);
assert.equal(regional.stats.processWidth,640);
assert.ok(complete.stats.processWidth>regional.stats.processWidth);
const regionPixels = new Resvg(regional.svgString).render().pixels;
assert.equal(regionPixels[(128*640+150)*4+3],0,'region reconstruction closed the ring');
assert.equal(regionPixels[(128*640+400)*4+3],255,'region reconstruction lost the solid piece');
assert.equal(vectorizeSourceCanvas(regionalSource,regionParams,91).stats.processWidth,complete.stats.processWidth);
console.log('Verified regional native resolution, retained hole/piece and cache invalidation.');
for (const [width, height] of [[320, 480], [390, 844], [667, 320], [1024, 600], [1440, 900]]) {
  for (const offset of [0, 80]) {
    const viewport = { width, height, left: offset, top: offset };
    const menu = { width: Math.min(252, width - 24), height: Math.min(480, height - 24) };
    for (const bottom of [30, height / 2, height - 4, height + 150]) {
      const anchor = { left: offset + 24, right: offset + 192, bottom: offset + bottom };
      const position = downloadPosition(anchor, menu, viewport);
      assert.ok(position.left >= offset + 12);
      assert.ok(position.top >= offset + 12);
      assert.ok(position.left + menu.width <= offset + width - 12);
      assert.ok(position.top + menu.height <= offset + height - 12);
      placements++;
    }
  }
}
console.log('Download list stayed within the viewport in ' + placements + ' placements.');
