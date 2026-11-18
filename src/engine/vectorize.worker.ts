/// <reference lib="webworker" />
/**
 * Runs the whole vectorization engine off the UI thread, so large images never freeze
 * the interface. Source pixels are only sent when the image (revision) changes; the
 * worker keeps one OffscreenCanvas per revision so the engine's stage cache still hits
 * when only fitting parameters change.
 */
import { createAutomaticVectorizer } from './automaticVectorizer';
import type { VectorizerParams } from './presets';

export interface WorkerRequest {
  id: number;
  revision: number;
  params: VectorizerParams;
  source?: { width: number; height: number; pixels: Uint8ClampedArray };
  aiKey: string | null;
  ai?: { width: number; height: number; pixels: Uint8ClampedArray };
}

let sourceCanvas: OffscreenCanvas | null = null;
let sourceRevision = -1;
let aiCanvas: OffscreenCanvas | null = null;
let aiKey: string | null = null;

function toCanvas(img: { width: number; height: number; pixels: Uint8ClampedArray }): OffscreenCanvas {
  const c = new OffscreenCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('OffscreenCanvas 2D no disponible');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.pixels), img.width, img.height), 0, 0);
  return c;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;
const vectorizeAutomatically = createAutomaticVectorizer();
let cancellation = 0;

scope.onmessage = async (ev: MessageEvent<WorkerRequest | {cancel:true}>) => {
  const req = ev.data;
  if ('cancel' in req) { cancellation++; return; }
  const version = cancellation;
  try {
    if (req.source) {
      sourceCanvas = toCanvas(req.source);
      sourceRevision = req.revision;
    }
    if (!sourceCanvas || sourceRevision !== req.revision) {
      throw new Error('Imagen fuente no disponible en el worker');
    }
    if (req.aiKey === null) {
      aiCanvas = null;
      aiKey = null;
    } else if (req.ai) {
      aiCanvas = toCanvas(req.ai);
      aiKey = req.aiKey;
    }
    const ai = req.aiKey !== null && req.aiKey === aiKey ? aiCanvas : null;
    const result = await vectorizeAutomatically(sourceCanvas, req.params, req.revision, ai,
      progress => scope.postMessage({id:req.id,progress}),()=>version!==cancellation);
    scope.postMessage({ id: req.id, ok: true, result });
  } catch (err) {
    if (err instanceof DOMException && err.name==='AbortError') {
      scope.postMessage({id:req.id,ok:true,cancelled:true}); return;
    }
    scope.postMessage({ id: req.id, ok: false, error: String(err) });
  }
};
