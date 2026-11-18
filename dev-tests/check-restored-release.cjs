// This is a rollback identity check, not a claim of improved vector quality.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const snapshot = require('./restored-release/source-manifest.json');
const normalize = (name, bytes) => /\.(ts|css|html|svg|json)$/.test(name)
  ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n')) : bytes;
function filesIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const name = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? filesIn(name) : [name];
  });
}
const actual = [...filesIn('src'), ...filesIn('public'), 'index.html', 'tsconfig.json', 'vite.config.ts'].sort();
assert.deepEqual(actual, Object.keys(snapshot.files).sort(), 'Product file list differs from the requested release');
for (const [name, expected] of Object.entries(snapshot.files)) {
  const hash = crypto.createHash('sha256').update(normalize(name, fs.readFileSync(name))).digest('hex');
  assert.equal(hash, expected, name + ' differs from the requested release');
}
assert.deepEqual(require('../package.json').dependencies, snapshot.runtimeDependencies);
console.log(`Verified ${actual.length} product files and runtime dependencies match ${snapshot.commit} (${snapshot.recordedAt}).`);
