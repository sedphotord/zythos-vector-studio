import { vectorizeSourceCanvas as recentVectorize, releaseQuantizedStage as releaseRecent, type VectorizationResult } from './vectorizer';
import { vectorizeSourceCanvas as classicVectorize, releaseQuantizedStage as releaseClassic } from './classic/vectorizer';
import type { VectorizerParams } from './presets';
import type { AnyCanvas } from './canvas';
import type { ProcessingProgress } from './cachedVectorizer';

/** Each studio choice selects a complete, isolated whole-image engine. */
export function vectorizeProfileSourceCanvas(
  source: AnyCanvas,
  params: VectorizerParams,
  revision = 0,
  ai: AnyCanvas | null = null,
  progress?: (event: ProcessingProgress) => void,
): VectorizationResult {
  if (params.presetId === 'recent') {
    releaseClassic();
    const result = recentVectorize(source, { ...params, presetId: 'illustration' }, revision, ai, progress);
    return { ...result, stats: { ...result.stats, engineVersion: 'recent' } };
  }
  releaseRecent();
  const result = classicVectorize(source, params, revision, ai, progress);
  return { ...result, stats: { ...result.stats, engineVersion: 'classic' } };
}
