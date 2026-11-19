import type { VectorizationResult } from "./vectorizer";
import { vectorizeProfileSourceCanvas } from "./profileEngine";
import type { VectorizerParams } from "./presets";
import type { AnyCanvas } from "./canvas";
import { scanImageEdges, type ScanEdges } from "./scanPreview";

/** Whole-image processing only: the engine reads the complete sheet and builds one shared palette. */
export interface ProcessingProgress {
  phase: "edges" | "background" | "palette" | "contours" | "fitting" | "cached";
  edges?: ScanEdges;
  vectorPreview?: { width: number; height: number; path: string };
}

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Vectorizes the complete image and keeps the last results by parameter set, so switching the
 * background option back and forth reuses the finished work. No per-logo analysis happens here.
 */
export function createCachedVectorizer() {
  let source: AnyCanvas | null = null,
    revision = -1,
    aiSource: AnyCanvas | null = null;
  const results = new Map<string, VectorizationResult>();
  return async (
    input: AnyCanvas,
    params: VectorizerParams,
    sourceRevision = 0,
    ai: AnyCanvas | null = null,
    progress: (p: ProcessingProgress) => void = () => {},
    cancelled: () => boolean = () => false,
  ): Promise<VectorizationResult> => {
    const check = () => {
      if (cancelled())
        throw new DOMException("Superseded processing", "AbortError");
    };
    if (source !== input || revision !== sourceRevision || aiSource !== ai) {
      source = input;
      revision = sourceRevision;
      aiSource = ai;
      results.clear();
    }
    const key = JSON.stringify(
      Object.keys(params)
        .sort()
        .map((name) => [name, params[name as keyof VectorizerParams]]),
    );
    const cached = results.get(key);
    if (cached) {
      results.delete(key);
      results.set(key, cached);
      progress({ phase: "cached" });
      return structuredClone({
        ...cached,
        stats: { ...cached.stats, cacheHit: true },
      });
    }
    const start = performance.now();
    await yieldTask();
    check();
    await scanImageEdges(ai ?? input, edges => progress({ phase: "edges", edges }), check);
    const result = vectorizeProfileSourceCanvas(input, params, sourceRevision, ai, (p) =>
      progress(p as ProcessingProgress),
    );
    check();
    result.stats = {
      ...result.stats,
      elapsedMs: Math.max(1, Math.round(performance.now() - start)),
      cacheHit: false,
    };
    results.set(key, result);
    while (results.size > 4) results.delete(results.keys().next().value!);
    return structuredClone(result);
  };
}
