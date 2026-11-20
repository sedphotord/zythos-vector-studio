/**
 * Main-thread client for the vectorization worker.
 * - Pixels are only transferred when the source image (revision) or AI canvas changes.
 * - While the worker is busy, only the LATEST request is kept (slider drags coalesce).
 * - Falls back to running on the main thread if workers are unavailable.
 */
import type { VectorizerParams } from './presets';
import type { VectorizationResult } from './vectorizer';
import { createCachedVectorizer, type ProcessingProgress } from './cachedVectorizer';
import type { WorkerRequest } from './vectorize.worker';

interface Pending {
  source: HTMLCanvasElement;
  params: VectorizerParams;
  revision: number;
  ai: HTMLCanvasElement | null;
  aiKey: string | null;
  resolve: (r: VectorizationResult | null) => void;
  reject: (e: unknown) => void;
  progress?: (progress: ProcessingProgress) => void;
  prefetch?: boolean;
}

let worker: Worker | null = null;
let workerFailed = false;
let busy = false;
let queued: Pending | null = null;
let current: Pending | null = null;
let nextId = 1;
let sentRevision = -1;
let sentSource: HTMLCanvasElement | null = null;
let sentAiKey: string | null = null;
let activeId = 0;
let fallbackVersion = 0;
const vectorizeAutomatically = createCachedVectorizer();

function getWorker(): Worker | null {
  if (workerFailed) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./vectorize.worker.ts', import.meta.url), { type: 'module' });
    const instance = worker;
    worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: VectorizationResult; error?: string; progress?: ProcessingProgress; cancelled?:boolean }>) => {
      if (ev.data.id !== activeId) return;
      if (ev.data.progress) { current?.progress?.(ev.data.progress); return; }
      const done = current;
      current = null;
      busy = false;
      if (done) {
        if (ev.data.cancelled) done.resolve(null);
        else if (ev.data.ok && ev.data.result) done.resolve(ev.data.result);
        else done.reject(new Error(ev.data.error ?? 'Error en el worker'));
      }
      pump();
    };
    worker.onerror = (ev) => {
      if(worker!==instance)return;
      console.warn('Worker de vectorización no disponible, usando el hilo principal:', ev.message);
      workerFailed = true;
      worker?.terminate();
      worker = null;
      const done = current;
      activeId = 0; current = done; busy = done !== null;
      if(done?.prefetch){done.resolve(null);current=null;busy=false;pump();}
      else if (done) void runOnMainThread(done);
      else pump();
    };
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

function pixelsOf(c: HTMLCanvasElement): { width: number; height: number; pixels: Uint8ClampedArray } {
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Contexto 2D no disponible');
  return { width: c.width, height: c.height, pixels: ctx.getImageData(0, 0, c.width, c.height).data };
}

async function runOnMainThread(p: Pending): Promise<void> {
  const version = fallbackVersion;
  try {
    p.resolve(await vectorizeAutomatically(p.source, p.params, p.revision, p.ai, p.progress,()=>version!==fallbackVersion));
  } catch (e) {
    if(e instanceof DOMException && e.name==='AbortError')p.resolve(null);
    else p.reject(e);
  } finally {
    busy = false; current = null; pump();
  }
}

function pump(): void {
  if (busy || !queued) return;
  const p = queued;
  queued = null;
  const w = getWorker();
  if (!w) {
    if (p.prefetch) { p.resolve(null); return; }
    busy = true; current = p;
    void runOnMainThread(p);
    return;
  }
  busy = true;
  current = p;
  const req: WorkerRequest = {
    id: nextId++,
    revision: p.revision,
    params: { ...p.params },
    aiKey: p.aiKey,
  };
  activeId = req.id;
  const transfer: Transferable[] = [];
  if (p.revision !== sentRevision || p.source !== sentSource) {
    req.source = pixelsOf(p.source);
    transfer.push(req.source.pixels.buffer);
    sentRevision = p.revision;
    sentSource = p.source;
  }
  if (p.aiKey !== null && p.ai && p.aiKey !== sentAiKey) {
    req.ai = pixelsOf(p.ai);
    transfer.push(req.ai.pixels.buffer);
  }
  sentAiKey = p.aiKey;
  w.postMessage(req, transfer);
}

/**
 * Vectorizes off the UI thread. Resolves with `null` when a newer request replaced this
 * one before it started (callers just ignore it).
 */
export function vectorizeInBackground(
  source: HTMLCanvasElement,
  params: VectorizerParams,
  revision: number,
  ai: HTMLCanvasElement | null,
  aiKey: string | null,
  progress?: (progress: ProcessingProgress) => void,
  prefetch = false,
): Promise<VectorizationResult | null> {
  return new Promise((resolve, reject) => {
    if (prefetch && (busy || queued)) { resolve(null); return; }
    if (!prefetch && current?.prefetch) cancelVectorizationPrefetch();
    if (worker && current && (current.source!==source || current.revision!==revision)) {
      worker.terminate();worker=null;
      current.resolve(null);current=null;busy=false;
      activeId=0;sentRevision=-1;sentSource=null;sentAiKey=null;
    } else if (worker && busy) worker.postMessage({cancel:true});
    else if (busy) fallbackVersion++;
    if (queued) queued.resolve(null); // superseded before it ever ran
    queued = { source, params, revision, ai, aiKey, resolve, reject, progress, prefetch };
    pump();
  });
}

/** Drop speculative work immediately; user requests never queue behind a warm-up. */
export function cancelVectorizationPrefetch(): void {
  if (queued?.prefetch) {queued.resolve(null);queued=null;}
  if (!current?.prefetch) return;
  worker?.terminate();worker=null;current.resolve(null);current=null;busy=false;
  activeId=0;sentRevision=-1;sentSource=null;sentAiKey=null;fallbackVersion++;
}
