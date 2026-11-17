/// <reference types="vite/client" />
import Upscaler from 'upscaler';
import type { ModelDefinition } from 'upscaler';
import * as tf from '@tensorflow/tfjs';

export type AiUpscaleMode = 'off' | 'auto' | 'coverage' | AiModelVariant;
export type AiModelVariant = 'slim-2x' | 'medium-2x' | 'slim-4x';

export interface AiSuperResResult {
  canvas: HTMLCanvasElement;
  variant: AiModelVariant;
  scale: number;
  elapsedMs: number;
  backend: string;
}

const MODEL_META: Record<
  AiModelVariant,
  { folder: string; scale: number; label: string; maxInputDim: number }
> = {
  'slim-2x': {
    folder: 'esrgan-slim/x2',
    scale: 2,
    label: 'ESRGAN Slim 2×',
    maxInputDim: 1024,
  },
  'medium-2x': {
    folder: 'esrgan-medium/x2',
    scale: 2,
    label: 'ESRGAN Medium 2×',
    maxInputDim: 1024,
  },
  'slim-4x': {
    folder: 'esrgan-slim/x4',
    scale: 4,
    label: 'ESRGAN Slim 4×',
    maxInputDim: 420,
  },
};

const upscalerCache = new Map<AiModelVariant, InstanceType<typeof Upscaler>>();

function getBaseUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  return base.endsWith('/') ? base : `${base}/`;
}

function buildLocalModelDefinition(variant: AiModelVariant): ModelDefinition {
  const meta = MODEL_META[variant];
  return {
    scale: meta.scale,
    modelType: 'layers',
    path: `${getBaseUrl()}models/${meta.folder}/model.json`,
    inputRange: [0, 255],
    outputRange: [0, 255],
    meta: {
      architecture: 'rdn',
    },
  };
}

async function getUpscalerForVariant(
  variant: AiModelVariant
): Promise<InstanceType<typeof Upscaler>> {
  await tf.ready();
  const cached = upscalerCache.get(variant);
  if (cached) return cached;

  const instance = new Upscaler({
    model: buildLocalModelDefinition(variant),
  });
  await instance.ready;
  upscalerCache.set(variant, instance);
  return instance;
}

export function getAiVariantLabel(variant: AiModelVariant): string {
  return MODEL_META[variant].label;
}

export function resolveAiVariant(
  mode: AiUpscaleMode,
  width: number,
  height: number,
  isSampleArtwork: boolean
): AiModelVariant | null {
  if (mode === 'off' || mode === 'coverage') return null;
  if (mode === 'auto') {
    const maxDim = Math.max(width, height);
    if (isSampleArtwork || maxDim >= 800) return null;
    return maxDim <= 340 ? 'slim-4x' : 'medium-2x';
  }
  return mode;
}

/**
 * Dilates neighboring opaque foreground RGB outward into transparent pixels so
 * neural RGB convolutions never bleed black [0,0,0] fringes into logo edges.
 */
function prepareAlphaSafeCanvases(sourceCanvas: HTMLCanvasElement): {
  rgbCanvas: HTMLCanvasElement;
  alphaCanvas: HTMLCanvasElement | null;
} {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) {
    return { rgbCanvas: sourceCanvas, alphaCanvas: null };
  }

  const srcData = srcCtx.getImageData(0, 0, w, h).data;
  let hasTransparency = false;
  for (let i = 3; i < srcData.length; i += 4) {
    if (srcData[i] < 252) {
      hasTransparency = true;
      break;
    }
  }

  if (!hasTransparency) {
    return { rgbCanvas: sourceCanvas, alphaCanvas: null };
  }

  const total = w * h;
  const rgbBuf = new Uint8ClampedArray(srcData.length);
  const alphaMask = new Uint8Array(total);
  for (let p = 0; p < total; p++) {
    const off = p * 4;
    const a = srcData[off + 3];
    if (a >= 32) {
      alphaMask[p] = 1;
      rgbBuf[off] = srcData[off];
      rgbBuf[off + 1] = srcData[off + 1];
      rgbBuf[off + 2] = srcData[off + 2];
      rgbBuf[off + 3] = 255;
    } else {
      rgbBuf[off] = 255;
      rgbBuf[off + 1] = 255;
      rgbBuf[off + 2] = 255;
      rgbBuf[off + 3] = 255;
    }
  }

  // Iterative 4-pass RGB dilation into transparent fringe
  let currMask = new Uint8Array(alphaMask);
  for (let pass = 0; pass < 4; pass++) {
    const nextMask = new Uint8Array(currMask);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        if (currMask[p]) continue;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          const rOff = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = rOff + xx;
            if (!currMask[q]) continue;
            const qi = q * 4;
            sumR += rgbBuf[qi];
            sumG += rgbBuf[qi + 1];
            sumB += rgbBuf[qi + 2];
            count++;
          }
        }
        if (count > 0) {
          const pi = p * 4;
          rgbBuf[pi] = Math.round(sumR / count);
          rgbBuf[pi + 1] = Math.round(sumG / count);
          rgbBuf[pi + 2] = Math.round(sumB / count);
          nextMask[p] = 1;
        }
      }
    }
    currMask = nextMask;
  }

  const rgbCanvas = document.createElement('canvas');
  rgbCanvas.width = w;
  rgbCanvas.height = h;
  const rctx = rgbCanvas.getContext('2d');
  rctx?.putImageData(new ImageData(rgbBuf, w, h), 0, 0);

  const alphaBuf = new Uint8ClampedArray(srcData.length);
  for (let p = 0; p < total; p++) {
    const off = p * 4;
    const a = srcData[off + 3];
    alphaBuf[off] = a;
    alphaBuf[off + 1] = a;
    alphaBuf[off + 2] = a;
    alphaBuf[off + 3] = 255;
  }
  const alphaCanvas = document.createElement('canvas');
  alphaCanvas.width = w;
  alphaCanvas.height = h;
  const actx = alphaCanvas.getContext('2d');
  actx?.putImageData(new ImageData(alphaBuf, w, h), 0, 0);

  return { rgbCanvas, alphaCanvas };
}

function fitInputCanvasForVariant(
  canvas: HTMLCanvasElement,
  maxInputDim: number
): HTMLCanvasElement {
  const maxDim = Math.max(canvas.width, canvas.height);
  if (maxDim <= maxInputDim) return canvas;
  const s = maxInputDim / maxDim;
  const w = Math.max(16, Math.round(canvas.width * s));
  const h = Math.max(16, Math.round(canvas.height * s));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, w, h);
  }
  return c;
}

export async function runLocalSuperResolution(
  sourceCanvas: HTMLCanvasElement,
  variant: AiModelVariant,
  options?: {
    signal?: AbortSignal;
    onProgress?: (percent: number) => void;
  }
): Promise<AiSuperResResult> {
  const t0 = performance.now();
  const meta = MODEL_META[variant];
  const upscaler = await getUpscalerForVariant(variant);

  const fittedInput = fitInputCanvasForVariant(sourceCanvas, meta.maxInputDim);
  const { rgbCanvas, alphaCanvas } = prepareAlphaSafeCanvases(fittedInput);

  const usePatches = Math.max(rgbCanvas.width, rgbCanvas.height) > 128;
  const runPass = async (
    targetCanvas: HTMLCanvasElement,
    progressOffset: number,
    progressWeight: number
  ) => {
    const tensor = await upscaler.upscale(targetCanvas, {
      output: 'tensor',
      patchSize: usePatches ? 128 : undefined,
      padding: usePatches ? 8 : undefined,
      awaitNextFrame: true,
      signal: options?.signal,
      progress: (pct: number) => {
        options?.onProgress?.(Math.min(1, progressOffset + pct * progressWeight));
      },
    });
    const [outH, outW] = tensor.shape;
    const raw = await tensor.data();
    tensor.dispose();
    return { outW, outH, raw };
  };

  const rgbOut = await runPass(rgbCanvas, 0, alphaCanvas ? 0.5 : 1.0);
  const alphaOut = alphaCanvas ? await runPass(alphaCanvas, 0.5, 0.5) : null;

  const { outW, outH, raw: rgbRaw } = rgbOut;
  const rgba = new Uint8ClampedArray(outW * outH * 4);
  const totalOut = outW * outH;
  const alphaRaw = alphaOut?.raw ?? null;

  for (let p = 0; p < totalOut; p++) {
    const rgbOff = p * 3;
    const dstOff = p * 4;
    rgba[dstOff] = Math.max(0, Math.min(255, Math.round(rgbRaw[rgbOff])));
    rgba[dstOff + 1] = Math.max(0, Math.min(255, Math.round(rgbRaw[rgbOff + 1])));
    rgba[dstOff + 2] = Math.max(0, Math.min(255, Math.round(rgbRaw[rgbOff + 2])));
    rgba[dstOff + 3] = alphaRaw
      ? Math.max(0, Math.min(255, Math.round(alphaRaw[rgbOff])))
      : 255;
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('No se pudo crear el lienzo de Super-Resolución IA.');
  }
  outCtx.putImageData(new ImageData(rgba, outW, outH), 0, 0);

  return {
    canvas: outCanvas,
    variant,
    scale: meta.scale,
    elapsedMs: Math.round(performance.now() - t0),
    backend: tf.getBackend() || 'webgl',
  };
}
