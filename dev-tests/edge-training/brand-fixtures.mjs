import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [cache, output] = process.argv.slice(2).map(path => resolve(path));
const require = createRequire(join(cache, 'package.json'));
const { Resvg } = require('@resvg/resvg-js');
const version = JSON.parse(readFileSync(join(cache, 'node_modules/simple-icons/package.json'), 'utf8')).version;
const brands = ['adidas', 'audi', 'cocacola', 'dell', 'fedex', 'github', 'ikea', 'intel',
  'mercedesbenz', 'nike', 'samsung', 'thomsonreuters'];
mkdirSync(output, { recursive: true });
const names = [];
for (const name of brands) {
  const path = join(cache, 'node_modules/simple-icons/icons', name + '.svg');
  let svg;
  try {
    svg = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    continue;
  }
  const padded = svg.replace('viewBox="0 0 24 24"', 'viewBox="-2 -2 28 28"');
  const render = new Resvg(padded, { fitTo: { mode: 'width', value: 192 }, font: { loadSystemFonts: false } });
  writeFileSync(join(output, name + '-source.png'), render.render().asPng());
  names.push(name);
}
writeFileSync(join(output, 'brands.json'), JSON.stringify({ version, names }, null, 2));
