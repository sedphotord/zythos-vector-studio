import { vectorizeSourceCanvas as recentVectorize, releaseQuantizedStage as releaseRecent, type VectorizationResult } from './vectorizer';
import { vectorizeSourceCanvas as classicVectorize, releaseQuantizedStage as releaseClassic } from './classic/vectorizer';
import type { VectorizerParams } from './presets';
import type { AnyCanvas } from './canvas';
import {preferReducedInk, reducedPaletteCandidates} from './autoInk';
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
  const paletteCandidates = params.presetId === 'logo' && params.colorCount === 0 &&
    !ai && !params.monochromeMode && typeof Path2D !== 'undefined'
    ? reducedPaletteCandidates(source) : [];
  const compareInks = paletteCandidates.length > 0;
  // Show only the winning contours. Forward phase progress during comparison.
  const report = compareInks && progress ? (event: ProcessingProgress) => {
    if (!event.vectorPreview) progress(event);
  } : progress;
  let result = classicVectorize(source, params, revision, ai, report);
  // A white-on-white comparison cannot establish that opaque white foreground
  // (for example an enclosed eye) would survive as white on a different page.
  const hasWhiteForeground = params.removeBg && result.layers.some(layer => Math.min(...layer.rgb) >= 230);
  if (compareInks && !hasWhiteForeground && result.layers.length > (params.removeBg ? 1 : 2)) {
    for (const colorCount of paletteCandidates) {
      const candidate = classicVectorize(source, {...params, colorCount}, revision, ai);
      if (preferReducedInk(source, result, candidate, params.antiGap)) result = candidate;
    }
  }
  if (compareInks && progress) {
    for (const path of result.wireframePaths) {
      progress({phase:'fitting',vectorPreview:{width:source.width,height:source.height,path}});
    }
  }
  return { ...result, stats: { ...result.stats, engineVersion: 'classic' } };
}
