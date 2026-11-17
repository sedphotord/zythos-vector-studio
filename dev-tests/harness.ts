// Dev-only regression harness: vectorizes degraded low-res logos and scores the
// rasterized SVG against the high-quality ground truth. Open /dev-tests/harness.html
import { vectorizeSourceCanvas } from '../src/engine/vectorizer';
import { STUDIO_PRESETS } from '../src/engine/presets';

const params = new URLSearchParams(location.search);
const names = (params.get('set') ?? 'aurora,brand,rd,symbols,images').split(',');
const sizes = (params.get('sizes') ?? '120,200,320').split(',');
const presetId = params.get('preset') ?? 'logo';
const useAi = params.get('ai') === '1';
const sourceDirectory = params.get('fixtures') === 'brands' ? './edge-training/brands' : './lowres';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = src.startsWith('blob:') ? src : src + '?v=' + Date.now();
  });
}

function toCanvas(img: CanvasImageSource, w: number, h: number, keepAlpha = false): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  if (!keepAlpha) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

async function rasterSvg(svg: string, w: number, h: number): Promise<HTMLCanvasElement> {
  const blob = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  const img = await loadImage(url).catch(() => null);
  URL.revokeObjectURL(url);
  if (!img) return toCanvas(document.createElement('canvas'), w, h);
  return toCanvas(img, w, h);
}

function score(a: HTMLCanvasElement, b: HTMLCanvasElement) {
  const w = a.width, h = a.height;
  const da = a.getContext('2d')!.getImageData(0, 0, w, h).data;
  const db = b.getContext('2d')!.getImageData(0, 0, w, h).data;
  let sum = 0, bad = 0;
  for (let i = 0; i < da.length; i += 4) {
    const d = (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2])) / 3;
    sum += d;
    if (d > 64) bad++;
  }
  const n = w * h;
  return { mae: +(sum / n).toFixed(2), badPct: +((bad / n) * 100).toFixed(2) };
}

const results: any[] = [];
(window as any).__results = results;
(window as any).__done = false;

const preset = STUDIO_PRESETS.find((p) => p.id === presetId)!;
const gtName = (n: string) => params.get('gt') ?? n;
const out = document.getElementById('out')!;

for (const name of names) {
  const gtImg = await loadImage(`${sourceDirectory}/${gtName(name)}_gt.png`);
  const gt = toCanvas(gtImg, gtImg.width, gtImg.height);
  for (const size of sizes) {
    const ext = params.get('ext') ?? 'jpg';
    const coverageRefinement = size.endsWith('runtime');
    const sourceSize = coverageRefinement ? size.slice(0, -'runtime'.length) : size;
    const srcImg = await loadImage(`${sourceDirectory}/${name}_${sourceSize}.${ext}`);
    const src = toCanvas(srcImg, srcImg.width, srcImg.height, ext === 'png');
    const t0 = performance.now();
    let aiCanvas: HTMLCanvasElement | null = null;
    if (useAi) {
      const sr = await import('../src/engine/superRes');
      const variant = sr.resolveAiVariant('auto', src.width, src.height, false);
      if (variant) aiCanvas = (await sr.runLocalSuperResolution(src, variant)).canvas;
    }
    const pathPrecision = coverageRefinement ? Number(params.get('fit') ?? preset.params.pathPrecision) : preset.params.pathPrecision;
    const res = vectorizeSourceCanvas(src, { presetId: preset.id, ...preset.params, pathPrecision, coverageRefinement }, Math.random(), aiCanvas);
    const ms = Math.round(performance.now() - t0);
    const raster = await rasterSvg(res.svgString, gt.width, gt.height);
    const bicubic = toCanvas(srcImg, gt.width, gt.height);
    const s = score(raster, gt);
    const base = score(bicubic, gt);
    const r = { name, size, ...s, bicubicMae: base.mae, nodes: res.stats.totalNodes,
      colors: res.stats.colorCount, coverageRefined: res.stats.coverageRefined, ms };
    results.push(r);

    const row = document.createElement('div');
    row.className = 'row';
    const box = document.createElement('div');
    box.className = 'svgbox';
    box.innerHTML = res.svgString;
    srcImg.style.width = '300px';
    row.append(srcImg, box, gtImg.cloneNode() as HTMLImageElement);
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(r, null, 1);
    row.append(pre);
    out.append(row);
  }
}
(window as any).__done = true;
