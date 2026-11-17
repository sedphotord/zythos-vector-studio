import { createRequire } from 'node:module';
import { createWriteStream, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

const cache = resolve(process.argv[2]);
const require = createRequire(join(cache, 'package.json'));
const { Resvg } = require('@resvg/resvg-js');
const tabler = join(cache, 'node_modules', '@tabler', 'icons');
const { version } = JSON.parse(readFileSync(join(tabler, 'package.json'), 'utf8'));
const output = createWriteStream(join(cache, 'coverage.bin'));
const names = [];
for (const variant of ['outline', 'filled']) {
  const dir = join(tabler, 'icons', variant);
  for (const name of readdirSync(dir).filter(name => name.endsWith('.svg')).sort()) {
    if (name.startsWith('brand-')) continue;
    const svg = readFileSync(join(dir, name), 'utf8').replaceAll('currentColor', '#000');
    const pixels = new Resvg(svg, { fitTo: { mode: 'width', value: 64 }, font: { loadSystemFonts: false } }).render().pixels;
    if (pixels.length !== 64 * 64 * 4) continue;
    const alpha = Buffer.alloc(64 * 64);
    for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3];
    if (!alpha.some(a => a > 127)) continue;
    if (!output.write(alpha)) await once(output, 'drain');
    names.push({ variant, name });
  }
}
output.end();
await once(output, 'finish');
writeFileSync(join(cache, 'manifest.json'), JSON.stringify({ source: 'Tabler Icons', version, license: 'MIT', names }));
console.log(`Rasterized ${names.length} vector icons from Tabler ${version}`);
