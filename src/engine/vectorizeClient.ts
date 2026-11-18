/**
 * Main-thread client for the vectorization worker.
 * - Pixels are only transferred when the source image (revision) or AI canvas changes.
 * - While the worker is busy, only the LATEST request is kept (slider drags coalesce).
 * - Falls back to running on the main thread if workers are unavailable.
 */
import type { VectorizerParams } from './presets';
import { vectorizeSourceCanvas, type VectorizationResult } from './vectorizer';
import type { WorkerRequest } from './vectorize.worker';

interface Pending {
  source: HTMLCanvasElement;
  params: VectorizerParams;
  revision: number;
  ai: HTMLCanvasElement | null;
  aiKey: string | null;
  resolve: (r: VectorizationResult | null) => void;
  reject: (e: unknown) => void;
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

function getWorker(): Worker | null {
  if (workerFailed) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./vectorize.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: VectorizationResult; error?: string }>) => {
      const done = current;
      current = null;
      busy = false;
      if (done) {
        if (ev.data.ok && ev.data.result) done.resolve(ev.data.result);
        else done.reject(new Error(ev.data.error ?? 'Error en el worker'));
      }
      pump();
    };
    worker.onerror = (ev) => {
      console.warn('Worker de vectorización no disponible, usando el hilo principal:', ev.message);
      workerFailed = true;
      worker?.terminate();
      worker = null;
      const done = current;
      current = null;
      busy = false;
      if (done) void runOnMainThread(done);
      pump();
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
  try {
    p.resolve(vectorizeSourceCanvas(p.source, p.params, p.revision, p.ai));
  } catch (e) {
    p.reject(e);
  }
}

function pump(): void {
  if (busy || !queued) return;
  const p = queued;
  queued = null;
  const w = getWorker();
  if (!w) {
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
  aiKey: string | null
): Promise<VectorizationResult | null> {
  return new Promise((resolve, reject) => {
    if (queued) queued.resolve(null); // superseded before it ever ran
    queued = { source, params, revision, ai, aiKey, resolve, reject };
    pump();
  });
}
