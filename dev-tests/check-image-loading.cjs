// Integrates the real HTML and main.ts with a simulated DOM. Decode and worker
// completion are controlled to reproduce overlapping uploads and stale results.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { build } = require('esbuild');
const { createCanvas } = require('@napi-rs/canvas');

async function main() {
  const { Window } = await import('happy-dom');
  const window = new Window({ url: 'http://localhost:5173', settings: {
    disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableComputedStyleRendering: true,
  } });
  window.document.write(fs.readFileSync('index.html', 'utf8'));
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLCanvasElement',
    'HTMLDialogElement', 'HTMLInputElement', 'File', 'ResizeObserver']) global[name] = name === 'window' ? window : window[name];
  global.requestAnimationFrame = window.requestAnimationFrame.bind(window);
  global.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
  global.getComputedStyle = window.getComputedStyle.bind(window);
  Object.defineProperty(window.HTMLButtonElement.prototype, 'commandForElement', { value: null });
  const native = new WeakMap();
  window.HTMLCanvasElement.prototype.getContext = function () {
    let canvas = native.get(this);
    if (!canvas || canvas.width !== this.width || canvas.height !== this.height) {
      canvas = createCanvas(this.width || 1, this.height || 1); native.set(this, canvas);
    }
    const ctx = canvas.getContext('2d');
    return new Proxy(ctx, { get(target, key) {
      if (key === 'drawImage') return (image, ...args) => target.drawImage(native.get(image) || image.native || image, ...args);
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }, set(target, key, value) { return Reflect.set(target, key, value, target); } });
  };
  const decodes = [], revoked = [], requests = [];
  global.__imageLoadingRequests = requests;
  let nextUrl = 0;
  URL.createObjectURL = () => 'blob:upload-' + ++nextUrl;
  URL.revokeObjectURL = url => revoked.push(url);
  let nextWidth = 640, nextHeight = 320;
  global.Image = class {
    constructor() {
      this.native = createCanvas(nextWidth, nextHeight); this.naturalWidth = nextWidth; this.naturalHeight = nextHeight;
      if (nextWidth > 3200) {
        const ctx = this.native.getContext('2d'); ctx.fillStyle = 'white'; ctx.fillRect(0,0,nextWidth,nextHeight);
        ctx.fillStyle = 'black'; ctx.fillRect(1000,500,50,50);
      }
    }
    decode() { return new Promise((resolve, reject) => decodes.push({ resolve, reject, url: this.src })); }
  };
  const built = await build({ entryPoints: ['src/main.ts'], bundle: true, write: false,
    platform: 'node', format: 'iife', logLevel: 'silent', plugins: [{ name: 'controlled-worker', setup(builder) {
      builder.onLoad({ filter: /vectorizeClient\.ts$/ }, () => ({ contents:
        'export function vectorizeInBackground(...args) { return new Promise((resolve, reject) => globalThis.__imageLoadingRequests.push({args,resolve,reject})); }', loader: 'js' }));
    } }] });
  vm.runInThisContext(built.outputFiles[0].text, { filename: 'image-loading-test.js' });
  const byId = id => window.document.getElementById(id);
  const stage = byId('comparison-stage');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  function result(label) {
    return { svgString: `<svg data-image="${label}"></svg>`, layers: [], nodes: [], wireframePaths: [],
      stats: { width: 640, height: 320, circlesCount: 0, ellipsesCount: 0, ellipticArcsCount: 0,
        roundRectsCount: 0, linesCount: 0, cornersCount: 0, curvesCount: 0, elapsedMs: 1 } };
  }
  function upload(name) {
    Object.defineProperty(byId('image-file-input'), 'files', { configurable: true, value: [new window.File(['image'], name, { type: 'image/png' })] });
    byId('image-file-input').dispatchEvent(new window.Event('change'));
  }
  function assertLoading() {
    assert.equal(stage.dataset.sourceState, 'loading');
    assert.equal(stage.getAttribute('aria-busy'), 'true');
    assert.equal(byId('processing-badge').hidden, false);
    assert.equal(byId('svg-render-container').innerHTML, '');
    assert.equal(byId('sbs-svg-container').innerHTML, '');
    assert.ok([...window.document.querySelectorAll('[data-export]')].every(button => button.disabled));
  }
  assertLoading();
  requests.shift().resolve(result('sample'));
  await tick();
  assert.equal(stage.dataset.sourceState, 'ready');
  upload('slow.png');
  assertLoading();
  upload('latest.png');
  decodes[1].resolve(); await tick();
  requests.shift().resolve(result('latest')); await tick();
  decodes[0].resolve(); await tick();
  assert.equal(requests.length, 0, 'an old decode started another vectorization');
  assert.ok(byId('svg-render-container').innerHTML.includes('latest'));
  upload('old-worker.png');
  decodes[2].resolve(); await tick();
  const staleWorker = requests.shift();
  upload('new-worker.png');
  staleWorker.resolve(result('stale')); await tick();
  assertLoading();
  byId('opt-remove-bg').dispatchEvent(new window.Event('change'));
  assert.equal(requests.length, 0, 'parameter changes processed the old source during decode');
  decodes[3].resolve(); await tick();
  requests.shift().resolve(result('newest')); await tick();
  assert.ok(byId('sbs-svg-container').innerHTML.includes('newest'));
  upload('broken.png');
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  decodes[4].reject(new Error('invalid image')); await tick();
  console.error = originalError;
  assert.equal(errors.length, 1);
  assert.equal(stage.dataset.sourceState, 'error');
  assert.equal(stage.getAttribute('aria-busy'), 'false');
  assert.ok(byId('processing-text').textContent.includes('No se pudo abrir'));
  assert.equal(byId('svg-render-container').innerHTML, '');
  byId('opt-remove-bg').dispatchEvent(new window.Event('change'));
  assert.equal(requests.length, 0, 'a failed decode must not resurrect the previous image');
  upload('interrupted.png');
  window.document.querySelector('[data-sample="badge"]').click();
  requests.shift().resolve(result('badge')); await tick();
  decodes[5].resolve(); await tick();
  assert.equal(requests.length, 0);
  assert.equal(stage.dataset.sourceState, 'ready');
  assert.ok(byId('svg-render-container').innerHTML.includes('badge'));
  assert.equal(revoked.length, 6, 'uploaded object URLs were not released');
  assert.ok([...window.document.querySelectorAll('[data-export]')].every(button => !button.disabled));
  nextWidth = 4000; nextHeight = 2000;
  upload('sheet.png'); decodes[6].resolve(); await tick();
  const sheetRequest = requests.shift();
  assert.equal(sheetRequest.args[0].width,3200);
  sheetRequest.resolve(result('sheet')); await tick();
  byId('region-select').click();
  assert.equal(stage.dataset.regionSelecting,'true');
  const overlay = byId('region-overlay');
  overlay.getBoundingClientRect = () => ({left:20,top:30,width:400,height:200});
  overlay.setPointerCapture = () => {};
  for (const [type,x,y] of [['pointerdown',120,80],['pointermove',160,100],['pointerup',160,100]])
    overlay.dispatchEvent(new window.PointerEvent(type,{pointerId:7,button:0,clientX:x,clientY:y,bubbles:true}));
  assert.equal(byId('region-x').value,'1000');
  assert.equal(byId('region-width').value,'400');
  byId('region-apply').click();
  assertLoading();
  const cropRequest = requests.shift();
  assert.equal(cropRequest.args[0].width,400);
  assert.equal(cropRequest.args[0].height,200);
  assert.equal(cropRequest.args[1].localProcessing,true);
  const ink = cropRequest.args[0].getContext('2d').getImageData(10,10,1,1).data;
  assert.equal(ink[0],0,'region must come from the original pixels, not the reduced preview');
  cropRequest.resolve(result('crop')); await tick();
  assert.equal(byId('region-restore').hidden,false);
  const logoPreset = window.document.querySelector('input[name="studio-preset"][value="logo"]');
  logoPreset.checked = true; logoPreset.dispatchEvent(new window.Event('change'));
  await new Promise(resolve=>setTimeout(resolve,30));
  const presetRequest = requests.shift();
  assert.ok(presetRequest,'preset change did not vectorize the selection');
  assert.equal(presetRequest.args[1].localProcessing,true,'changing preset lost regional mode');
  presetRequest.resolve(result('crop-logo-preset')); await tick();
  byId('region-select').click();
  byId('region-x').value='50000'; byId('region-x').dispatchEvent(new window.Event('change'));
  assert.equal(byId('region-x').value,'3999');
  assert.equal(byId('region-apply').disabled,true);
  byId('region-cancel').click();
  assert.equal(requests.length,0,'canceling a selection must retain the current vector');
  byId('region-restore').click();
  const restoreRequest = requests.shift();
  assert.equal(restoreRequest.args[0].width,3200);
  assert.equal(restoreRequest.args[1].localProcessing,false);
  restoreRequest.resolve(result('restored')); await tick();
  assert.equal(byId('region-restore').hidden,true);
  await window.happyDOM.close();
  console.log('Verified loading races, errors, original-resolution region selection, coordinate limits, cancellation and full-image restoration.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
