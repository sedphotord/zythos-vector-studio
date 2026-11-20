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
  let reduceScanMotion = true;
  window.matchMedia = () => ({get matches() { return reduceScanMotion; }, addEventListener() {}});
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
    define: { 'import.meta.env.DEV': 'false' },
    platform: 'node', format: 'iife', logLevel: 'silent', plugins: [{ name: 'controlled-worker', setup(builder) {
      builder.onLoad({ filter: /vectorizeClient\.ts$/ }, () => ({ contents:
        'export function cancelVectorizationPrefetch() {} export function vectorizeInBackground(...args) { return new Promise((resolve, reject) => globalThis.__imageLoadingRequests.push({args,resolve,reject})); }', loader: 'js' }));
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
  staleWorker.args[5]({phase:'background'});
  assert.equal(byId('processing-text').textContent,'Cargando imagen…','stale progress replaced the new load status');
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
  window.document.querySelector('[data-sample="hummingbird"]').click();
  requests.shift().resolve(result('hummingbird')); await tick();
  decodes[5].resolve(); await tick();
  assert.equal(requests.length, 0);
  assert.equal(stage.dataset.sourceState, 'ready');
  assert.ok(byId('svg-render-container').innerHTML.includes('hummingbird'));
  assert.equal(revoked.length, 6, 'uploaded object URLs were not released');
  assert.ok([...window.document.querySelectorAll('[data-export]')].every(button => !button.disabled));
  nextWidth = 4000; nextHeight = 2000;
  upload('sheet.png'); decodes[6].resolve(); await tick();
  const sheetRequest = requests.shift();
  assert.equal(window.document.querySelectorAll('[data-sample]').length,1);
  assert.ok(window.document.querySelector('.studio-header input[name="view-mode"]'));
  assert.ok(byId('comparison-stage').contains(byId('zoom-in-btn')));
  assert.equal(sheetRequest.args[0].width,4000,'automatic analysis needs original source pixels');
  assert.equal(byId('region-select'),null,'manual selection must be removed');
  sheetRequest.args[5]({phase:'palette'});
  assert.equal(byId('scan-surface').hidden,false);
  assert.equal(byId('scan-region'),null,'per-logo region overlay must be removed');
  assert.ok(byId('processing-text').textContent.includes('Analizando colores'));
  sheetRequest.args[5]({phase:'edges',edges:{width:2,height:2,y:0,rows:1,pixels:new Uint8ClampedArray([110,213,247,255,0,0,0,0])}});
  assert.equal(byId('scan-edges').width,2);
  assert.equal(byId('scan-cursor').hidden,false);
  sheetRequest.args[5]({phase:'fitting',vectorPreview:{width:4000,height:2000,path:'M1 2L3 4Z'}});
  assert.equal(byId('scan-vectors').querySelector('path').getAttribute('d'),'M1 2L3 4Z');
  sheetRequest.args[5]({phase:'fitting'});
  assert.ok(byId('processing-text').textContent.includes('Ajustando'));
  const completed=result('sheet');
  sheetRequest.resolve(completed);await tick();
  assert.ok(byId('processing-summary').textContent.includes('Imagen procesada'));
  byId('opt-remove-bg').checked=true;byId('opt-remove-bg').dispatchEvent(new window.Event('change'));
  await new Promise(resolve=>setTimeout(resolve,30));
  const removing=requests.shift();
  assert.equal(byId('scan-vectors').childElementCount,0,'previous trace leaked into a new scan');
  assert.ok(byId('processing-text').textContent.includes('Eliminando fondo'));
  removing.args[5]({phase:'fitting'});
  assert.ok(byId('processing-text').textContent.includes('Eliminando fondo'));
  removing.resolve(result('no-background'));await tick();
  byId('opt-remove-bg').checked=false;byId('opt-remove-bg').dispatchEvent(new window.Event('change'));
  await new Promise(resolve=>setTimeout(resolve,30));
  const restoring=requests.shift();
  assert.ok(byId('processing-text').textContent.includes('Restaurando fondo'));
  restoring.args[5]({phase:'cached'});
  const saved=result('restored');saved.stats.cacheHit=true;
  restoring.resolve(saved);await tick();
  assert.equal(stage.dataset.sourceState,'ready');
  assert.ok(byId('processing-summary').textContent.includes('guardado'));
  const recent=window.document.querySelector('input[name="studio-preset"][value="recent"]');
  assert.ok(recent,'the separate recent profile is missing');
  assert.equal(window.document.querySelectorAll('input[name="studio-preset"]').length,6);
  recent.checked=true;recent.dispatchEvent(new window.Event('change',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,30));
  const recentRequest=requests.shift();
  assert.equal(recentRequest.args[1].presetId,'recent');
  assert.equal(recentRequest.args[1].pathPrecision,9);
  recentRequest.resolve(result('recent-profile'));await tick();
  assert.equal(recent.checked,true);
  const illustration=window.document.querySelector('input[name="studio-preset"][value="illustration"]');
  illustration.checked=true;illustration.dispatchEvent(new window.Event('change',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,30));
  const classicRequest=requests.shift();
  assert.equal(classicRequest.args[1].presetId,'illustration');
  classicRequest.resolve(result('classic-profile'));await tick();
  assert.equal(recent.checked,false,'switching back left both profiles selected');
  // A completed worker must finish its real stroke reveal, and an obsolete reveal
  // must never dismiss the loading state of a newer upload.
  reduceScanMotion = false;
  const animations=[];
  window.SVGElement.prototype.animate = window.HTMLElement.prototype.animate = function() {
    let done,fail;
    const animation={finished:new Promise((resolve,reject)=>{done=resolve;fail=reject}),
      cancel(){fail(new DOMException('cancel','AbortError'));},done(){done();}};
    animations.push(animation);return animation;
  };
  const startDrawing = async () => {
    byId('opt-remove-bg').checked=!byId('opt-remove-bg').checked;
    byId('opt-remove-bg').dispatchEvent(new window.Event('change'));
    await new Promise(resolve=>setTimeout(resolve,30));
    const request=requests.shift();
    request.args[5]({phase:'fitting',vectorPreview:{width:640,height:320,path:'M1 2L3 4Z'}});
    request.resolve(result('animated'));await tick();
    assert.equal(stage.dataset.processingPhase,'preview');
    assert.ok(byId('processing-text').textContent.includes('Resultado listo'));
  };
  await startDrawing();
  assert.equal(stage.dataset.sourceState,'loading');
  animations.at(-1).done();await tick();
  assert.equal(stage.dataset.sourceState,'revealing');
  animations.at(-1).done();await tick();
  assert.equal(stage.dataset.sourceState,'ready');
  await startDrawing();
  animations.at(-1).done();await tick();
  assert.equal(stage.dataset.sourceState,'revealing');
  upload('after-animation.png');await tick();
  assert.equal(stage.dataset.sourceState,'loading');
  assert.equal(byId('processing-text').textContent,'Cargando imagen…');
  assert.equal(byId('svg-render-container').innerHTML,'');
  decodes[7].resolve();await tick();requests.shift().resolve(result('after-animation'));await tick();
  assert.equal(stage.dataset.sourceState,'ready');
  // The overlay follows the displayed DOM rectangle rather than a separate fit calculation.
  const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height,x:left,y:top});
  stage.getBoundingClientRect=()=>rect(10,20,800,600);
  byId('artboard-frame').getBoundingClientRect=()=>rect(-150,-80,1600,800);
  byId('sbs-svg-container').getBoundingClientRect=()=>rect(410,50,400,200);
  byId('sbs-svg-container').parentElement.getBoundingClientRect=()=>rect(410,50,400,500);
  byId('zoom-hd-btn').click();
  assert.equal(byId('scan-surface').style.width,'1600px');
  assert.equal(byId('scan-surface').style.height,'800px');
  assert.equal(byId('scan-surface').style.left,'-160px');
  assert.equal(byId('scan-surface').style.top,'-100px');
  const sbsMode=window.document.querySelector('input[name="view-mode"][value="side-by-side"]');
  sbsMode.checked=true;sbsMode.dispatchEvent(new window.Event('change'));
  assert.equal(byId('scan-surface').style.width,'400px');
  assert.equal(byId('scan-surface').style.left,'400px');
  assert.equal(byId('scan-surface').style.top,'30px');
  assert.equal(byId('scan-clip').style.clipPath,'inset(30px 0px 70px 400px)');
  assert.equal(byId('split-control-bar'),null,'the old comparison bar remains');
  const compareMode=window.document.querySelector('input[name="view-mode"][value="compare"]');
  compareMode.checked=true;compareMode.dispatchEvent(new window.Event('change'));
  const handle=byId('split-divider-line').querySelector('[role="slider"]');
  handle.dispatchEvent(new window.KeyboardEvent('keydown',{key:'End',bubbles:true}));assert.equal(handle.getAttribute('aria-valuenow'),'100');
  handle.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Home',bubbles:true}));assert.equal(handle.getAttribute('aria-valuenow'),'0');
  handle.dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));assert.equal(handle.getAttribute('aria-valuenow'),'5');
  await window.happyDOM.close();
  console.log('Verified loading races, scanner progress, original resolution, removed manual controls and background/cache messages.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
