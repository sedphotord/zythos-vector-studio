import {buildSvgDocument, type VectorizationResult} from './engine/vectorizer';
import {buildSvgDocument as buildClassicSvg} from './engine/classic/vectorizer';

/** Anti-gap changes only SVG painting; reuse the fitted paths, nodes and palette. */
export function antiGapVariant(result: VectorizationResult, antiGap: boolean): VectorizationResult {
  const copy=structuredClone(result);
  copy.svgString=(copy.stats.engineVersion==='classic'?buildClassicSvg:buildSvgDocument)(copy.stats.width,copy.stats.height,copy.layers,antiGap);
  copy.stats.svgBytes=new Blob([copy.svgString]).size;copy.stats.cacheHit=true;
  return copy;
}
