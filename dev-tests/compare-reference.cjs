// node dev-tests/compare-reference.cjs <Vectorizer.AI-export.svg> [output-directory]
// User-provided reference is used for evaluation only, never as training data.
const fs = require('node:fs');
const { resolve, join } = require('node:path');
const { Module } = require('node:module');
const { buildSync } = require('esbuild');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { Resvg } = require('@resvg/resvg-js');
global.OffscreenCanvas = function (w, h) { return createCanvas(w, h); };
function bundle(path) {
  const built = buildSync({ entryPoints: [path], bundle: true, platform: 'node', format: 'cjs', write: false });
  const mod = new Module(path); mod._compile(built.outputFiles[0].text, path + '.cjs'); return mod.exports;
}
async function render(svg) {
  return loadImage(new Resvg(svg, { background: 'white', fitTo: { mode: 'width', value: 2000 },
    font: { loadSystemFonts: false } }).render().asPng());
}
async function main() {
  if (!process.argv[2]) throw new Error('Provide the SVG export of the same av_28077 sheet.');
  const output = resolve(process.argv[3] || 'dev-tests/vai/current');
  fs.mkdirSync(output, { recursive: true });
  const reference = fs.readFileSync(process.argv[2], 'utf8');
  const input = await loadImage('av_28077.webp');
  const source = createCanvas(input.width, input.height);
  source.getContext('2d').drawImage(input, 0, 0);
  const result = bundle('src/engine/vectorizer.ts').vectorizeSourceCanvas(source, {
    presetId: 'logo', colorCount: 0, curveSmoothing: 70, pathPrecision: 8, minArea: 8,
    cornerAngle: 50, preBlur: 0, removeBg: true, antiGap: true, monochromeMode: false });
  fs.writeFileSync(join(output, 'zythos.svg'), result.svgString);
  const xray = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${input.width} ${input.height}">` +
    result.wireframePaths.map(d => `<path d="${d}" fill="#4586af" fill-opacity=".12" fill-rule="evenodd" stroke="#1469af" stroke-width="1"/>`).join('') +
    result.nodes.map(n => `<circle cx="${n.x}" cy="${n.y}" r="1.4" fill="#dc563f"/>`).join('') + '</svg>';
  const referenceXray = reference.replace(/ (?:stroke|stroke-width|stroke-linejoin|fill-opacity|stroke-opacity)="[^"]*"/g, '')
    .replace(/<(path|circle|ellipse|rect|polygon)\b/g, '<$1 stroke="#1469af" stroke-width=".4" fill-opacity=".12"');
  const images = [input, await render(result.svgString), await render(xray), await render(referenceXray)];
  const logos = bundle('dev-tests/logo-grid.ts').LOGO_GRID;
  const rows = [];
  for (let page = 0; page < Math.ceil(logos.length / 16); page++) {
    const group = logos.slice(page * 16, page * 16 + 16);
    const sheet = createCanvas(1200, 52 + group.length * 152), ctx = sheet.getContext('2d');
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.font = 'bold 17px Arial'; ctx.fillStyle = '#18314a';
    ['Original', 'Zythos', 'Zythos: nodos', 'Vectorizer: esquemas'].forEach((label, i) => ctx.fillText(label, i * 300 + 12, 28));
    for (const [row, [name, x0, y0, x1, y1]] of group.entries()) {
      const y = 52 + row * 152;
      ctx.fillStyle = '#18314a'; ctx.font = '14px Arial'; ctx.fillText(name, 12, y + 14);
      for (const [col, image] of images.entries()) {
        const sx = x0 / 650 * image.width, sy = y0 / 366 * image.height;
        const sw = (x1 - x0) / 650 * image.width, sh = (y1 - y0) / 366 * image.height;
        const factor = Math.min(274 / sw, 120 / sh);
        ctx.drawImage(image, sx, sy, sw, sh, col * 300 + 13, y + 22, sw * factor, sh * factor);
      }
      const nodes = result.nodes.filter(n => n.x >= x0 / 650 * input.width && n.x <= x1 / 650 * input.width &&
        n.y >= y0 / 366 * input.height && n.y <= y1 / 366 * input.height).length;
      rows.push({ name, nodes });
    }
    fs.writeFileSync(join(output, `page-${page + 1}.png`), sheet.toBuffer('image/png'));
  }
  fs.writeFileSync(join(output, 'audit.json'), JSON.stringify({ stats: result.stats, logos: rows }, null, 2));
  console.log(`Rendered ${rows.length} regions against the supplied reference in ${Math.ceil(logos.length / 16)} pages: ${output}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
