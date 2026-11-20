import {
  SAMPLE_ARTWORKS,
  STUDIO_PRESETS,
  generateSampleRaster,
  type PresetId,
  type VectorizerParams,
} from './engine/presets';
import {
  buildReactComponentCode,
  buildSvgDocument,
  type VectorizationResult,
} from './engine/vectorizer';
import { vectorizeInBackground, cancelVectorizationPrefetch } from './engine/vectorizeClient';
import {StudioCache, type SavedImage, type SavedSettings} from './studioCache';
import {antiGapVariant} from './resultVariants';
import { downloadPosition } from './downloadPosition';
import type { ProcessingProgress } from './engine/cachedVectorizer';
import { createScanDrawing } from './scanDrawing';
import {
  exportToDxf,
  exportToEps,
  exportToPdf,
  exportToSvg,
} from './engine/exporters';
import type { AiModelVariant, AiUpscaleMode } from './engine/superRes';
import {
  canRestoreArtwork,
  LOW_RES_RESTORE_MAX_DIM,
} from './engine/lowResRestore';

/** Last stop of the colors slider means "Auto" (palette size detected from the image). */
const AUTO_COLORS_SLIDER_VALUE = 25;
const MAX_ZOOM_SCALE = 20;

// Mandatory progressive polyfill feature-detection for Invoker Commands API (modern-web-guidance)
if (!('commandForElement' in HTMLButtonElement.prototype)) {
  import('invokers-polyfill');
}

type ViewMode = 'compare' | 'side-by-side' | 'vector-only' | 'wireframe';
type CodeTab = 'svg' | 'react';

interface AiUpscaleCache {
  sourceRevision: number;
  variant: AiModelVariant;
  canvas: HTMLCanvasElement;
  elapsedMs: number;
  backend: string;
}

interface AppState {
  sourceName: string;
  sourceCanvas: HTMLCanvasElement;
  sourceRevision: number;
  isSampleArtwork: boolean;
  params: VectorizerParams;
  aiEnabled: boolean;
  aiMode: AiUpscaleMode;
  aiCache: AiUpscaleCache | null;
  viewMode: ViewMode;
  splitPercent: number;
  zoomScale: number;
  panX: number;
  panY: number;
  showCheckerboard: boolean;
  activeCodeTab: CodeTab;
  paletteCustomized: boolean;
  result: VectorizationResult | null;
}

function getEl<T extends Element>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Elemento requerido no encontrado: #${id}`);
  return el as unknown as T;
}

// DOM References
const sampleButtonsContainer = getEl<HTMLDivElement>('sample-buttons');
const fileInput = getEl<HTMLInputElement>('image-file-input');
const downloadMenu = getEl<HTMLDivElement>('download-menu');
const downloadToggle = getEl<HTMLButtonElement>('download-toggle');

const comparisonStage = getEl<HTMLDivElement>('comparison-stage');
const singleViewport = getEl<HTMLDivElement>('single-viewport');
const sideBySideViewport = getEl<HTMLDivElement>('side-by-side-viewport');
const artboardFrame = getEl<HTMLDivElement>('artboard-frame');
const svgRenderContainer = getEl<HTMLDivElement>('svg-render-container');
const wireframeOverlay = getEl<SVGSVGElement>('wireframe-overlay');
const rasterPreviewCanvas = getEl<HTMLCanvasElement>('raster-preview-canvas');
const sbsRasterCanvas = getEl<HTMLCanvasElement>('sbs-raster-canvas');
const sbsSvgContainer = getEl<HTMLDivElement>('sbs-svg-container');
const dropOverlay = getEl<HTMLDivElement>('drop-overlay');
const processingBadge = getEl<HTMLDivElement>('processing-badge');
const processingText = getEl<HTMLSpanElement>('processing-text');
const scanSurface = getEl<HTMLDivElement>('scan-surface');
const scanClip = getEl<HTMLDivElement>('scan-clip');
const scanPreview = getEl<HTMLCanvasElement>('scan-preview');
const scanEdges = getEl<HTMLCanvasElement>('scan-edges');
const scanVectors = getEl<SVGSVGElement>('scan-vectors');
const scanCursor = getEl<HTMLDivElement>('scan-cursor');
const scanMotionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const scanDrawing = createScanDrawing(() => scanMotionPreference.matches);
scanMotionPreference.addEventListener('change', () => {
  if (scanMotionPreference.matches) scanDrawing.reset();
});
const processingSummary = getEl<HTMLParagraphElement>('processing-summary');

const historyTrack = getEl<HTMLDivElement>('image-history');
const historyNote = getEl<HTMLSpanElement>('history-note');
const historyStatus = getEl<HTMLParagraphElement>('history-status');
const historyPrevious = getEl<HTMLButtonElement>('history-previous');
const historyNext = getEl<HTMLButtonElement>('history-next');

const zoomOutBtn = getEl<HTMLButtonElement>('zoom-out-btn');
const zoomResetBtn = getEl<HTMLButtonElement>('zoom-reset-btn');
const zoomInBtn = getEl<HTMLButtonElement>('zoom-in-btn');
const zoomHdBtn = getEl<HTMLButtonElement>('zoom-hd-btn');
const zoomMaxBtn = getEl<HTMLButtonElement>('zoom-max-btn');
const splitDividerLine = getEl<HTMLDivElement>('split-divider-line');

// Telemetry DOM
const statDimensions = getEl<HTMLElement>('stat-dimensions');
const statColors = getEl<HTMLElement>('stat-colors');
const statCircles = getEl<HTMLElement>('stat-circles');
const statShapes = getEl<HTMLElement>('stat-shapes');
const statLines = getEl<HTMLElement>('stat-lines');
const statCorners = getEl<HTMLElement>('stat-corners');
const statCurves = getEl<HTMLElement>('stat-curves');
const statPaths = getEl<HTMLElement>('stat-paths');
const statSize = getEl<HTMLElement>('stat-size');

// Parameter Controls
const paramColors = getEl<HTMLInputElement>('param-colors');
const valColors = getEl<HTMLOutputElement>('val-colors');

const paramCurveSmoothing = getEl<HTMLInputElement>('param-curve-smoothing');
const valCurveSmoothing = getEl<HTMLOutputElement>('val-curve-smoothing');

const paramPrecision = getEl<HTMLInputElement>('param-precision');
const valPrecision = getEl<HTMLOutputElement>('val-precision');

const paramMinArea = getEl<HTMLInputElement>('param-min-area');
const valMinArea = getEl<HTMLOutputElement>('val-min-area');

const paramCornerAngle = getEl<HTMLInputElement>('param-corner-angle');
const valCornerAngle = getEl<HTMLOutputElement>('val-corner-angle');

const paramPreBlur = getEl<HTMLInputElement>('param-pre-blur');
const valPreBlur = getEl<HTMLOutputElement>('val-pre-blur');

const optRemoveBg = getEl<HTMLInputElement>('opt-remove-bg');
const optAntiGap = getEl<HTMLInputElement>('opt-anti-gap');
const optCheckerboard = getEl<HTMLInputElement>('opt-checkerboard');
const optAiUpscale = getEl<HTMLInputElement>('opt-ai-upscale');
const paramAiModel = getEl<HTMLSelectElement>('param-ai-model');
const aiSrStatus = getEl<HTMLParagraphElement>('ai-sr-status');

const resetParamsBtn = getEl<HTMLButtonElement>('reset-params-btn');
const resetPaletteBtn = getEl<HTMLButtonElement>('reset-palette-btn');
const paletteList = getEl<HTMLUListElement>('palette-list');

const exportSvgBtn = getEl<HTMLButtonElement>('export-svg-btn');
const exportPdfBtn = getEl<HTMLButtonElement>('export-pdf-btn');
const exportEpsBtn = getEl<HTMLButtonElement>('export-eps-btn');
const exportDxfBtn = getEl<HTMLButtonElement>('export-dxf-btn');
const exportPngBtn = getEl<HTMLButtonElement>('export-png-btn');
const exportIllustratorBtn = getEl<HTMLButtonElement>('export-illustrator-btn');
const exportCorelBtn = getEl<HTMLButtonElement>('export-corel-btn');

// Dialog DOM
const svgCodeDialog = getEl<HTMLDialogElement>('svg-code-dialog');
const tabSvgCode = getEl<HTMLButtonElement>('tab-svg-code');
const tabReactCode = getEl<HTMLButtonElement>('tab-react-code');
const codePreviewContent = getEl<HTMLElement>('code-preview-content');
const copyCodeBtn = getEl<HTMLButtonElement>('copy-code-btn');
const copyStatusMsg = getEl<HTMLDivElement>('copy-status-msg');

// Initial Preset
const defaultSample = SAMPLE_ARTWORKS.find((sample) => sample.id === 'hummingbird')!;
const defaultPreset = STUDIO_PRESETS.find((preset) => preset.id === defaultSample.recommendedPreset)!;

const state: AppState = {
  sourceName: defaultSample.name,
  sourceCanvas: generateSampleRaster('hummingbird'),
  sourceRevision: 1,
  isSampleArtwork: true,
  params: {
    presetId: defaultPreset.id,
    ...defaultPreset.params,
  },
  aiEnabled: true,
  aiMode: 'auto',
  aiCache: null,
  viewMode: 'compare',
  splitPercent: 50,
  zoomScale: 1,
  panX: 0,
  panY: 0,
  showCheckerboard: true,
  activeCodeTab: 'svg',
  paletteCustomized: false,
  result: null,
};

const studioCache = new StudioCache();
let activeHistoryId: string | null = null;
let historyImages: SavedImage[] = [];
let historyRenderToken = 0;
let warmTimer: ReturnType<typeof setTimeout> | undefined;
const thumbnailUrls = new Map<string,string>();
const savedSettings = (): SavedSettings => ({params:{...state.params},aiEnabled:state.aiEnabled,aiMode:state.aiMode});
const effectiveCacheSettings = (): SavedSettings => {
  const settings=savedSettings();
  return resolveTargetAiVariant() || (state.aiEnabled && state.aiMode==='coverage')
    ? settings : {...settings,aiEnabled:false,aiMode:'off'};
};
const sourceCacheId = () => activeHistoryId ?? `session:${state.sourceRevision}`;

function cancelWarmVariants(): void {
  clearTimeout(warmTimer);warmTimer=undefined;cancelVectorizationPrefetch();
  historyNote.textContent=studioCache.isPersistent?'Guardado en este navegador':'Temporal en esta pestaña';
}

function focusHistoryImage(button: HTMLButtonElement | undefined | null): void {
  if(!button)return;
  button.focus({preventScroll:true});
  const item=button.parentElement!;
  const left=item.offsetLeft,right=left+item.offsetWidth;
  if(left<historyTrack.scrollLeft)historyTrack.scrollTo({left,behavior:'instant'});
  else if(right>historyTrack.scrollLeft+historyTrack.clientWidth)historyTrack.scrollTo({left:right-historyTrack.clientWidth,behavior:'instant'});
}

async function refreshHistory(): Promise<void> {
  const token=++historyRenderToken,images=await studioCache.list();if(token!==historyRenderToken)return;
  historyImages=images;
  const focused=(document.activeElement as HTMLElement|null)?.closest<HTMLElement>('[data-history-id]')?.dataset.historyId;
  for(const[id,url]of thumbnailUrls)if(!images.some(i=>i.id===id)){URL.revokeObjectURL(url);thumbnailUrls.delete(id);}
  const fragment=document.createDocumentFragment();
  for(const[at,image]of images.entries()){
    const item=document.createElement('div');item.className='history-item';item.setAttribute('role','group');item.setAttribute('aria-roledescription','diapositiva');item.setAttribute('aria-label',`${at+1} de ${images.length}`);
    const open=document.createElement('button');open.type='button';open.className='history-open';open.dataset.historyId=image.id;
    open.setAttribute('aria-label',`Abrir ${image.name}`);open.setAttribute('aria-pressed',String(image.id===activeHistoryId));
    let url=thumbnailUrls.get(image.id);if(!url){url=URL.createObjectURL(image.thumbnail);thumbnailUrls.set(image.id,url);}
    const thumb=document.createElement('img');thumb.src=url;thumb.alt='';thumb.width=72;thumb.height=56;thumb.loading='lazy';
    const name=document.createElement('span');name.textContent=image.name;name.title=image.name;open.append(thumb,name);
    open.addEventListener('click',()=>{
      const url=new URL(window.location.href);for(const key of ['test','sample','preset'])url.searchParams.delete(key);
      window.history.replaceState(null,'',url);
      void loadImageFile(new File([image.source],`${image.name}.png`,{type:'image/png'}),image);
    });
    const remove=document.createElement('button');remove.type='button';remove.className='history-remove icon-btn';remove.setAttribute('aria-label',`Eliminar del historial: ${image.name}`);
    remove.innerHTML='<svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true"><path d="M4 6h12M8 3.5h4M6 6l.7 10h6.6L14 6M8.5 8.5v5M11.5 8.5v5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    remove.addEventListener('click',async()=>{
      const wasActive=activeHistoryId===image.id,revision=state.sourceRevision;
      cancelWarmVariants();if(wasActive)activeHistoryId=null;
      try {
        await studioCache.remove(image.id);await refreshHistory();
        historyStatus.textContent=`${image.name} eliminada del historial.`;
        focusHistoryImage(historyTrack.querySelectorAll<HTMLButtonElement>('.history-open')[Math.min(at,historyImages.length-1)]);
      }catch{
        if(wasActive && revision===state.sourceRevision && activeHistoryId===null)activeHistoryId=image.id;
        await refreshHistory();historyStatus.textContent='No se pudo eliminar la imagen. Inténtalo de nuevo.';
      }
    });
    item.append(open,remove);fragment.append(item);
  }
  if(!images.length){const empty=document.createElement('p');empty.className='history-empty';empty.textContent='Las imágenes que abras aparecerán aquí.';fragment.append(empty);}
  const scroll=historyTrack.scrollLeft;historyTrack.replaceChildren(fragment);historyTrack.scrollLeft=scroll;
  if(focused)focusHistoryImage(Array.from(historyTrack.querySelectorAll<HTMLButtonElement>('[data-history-id]')).find(b=>b.dataset.historyId===focused));
  historyNote.textContent=studioCache.isPersistent?'Guardado en este navegador':'Temporal en esta pestaña';
  updateHistoryNavigation();
}

function updateHistoryNavigation(): void {
  historyPrevious.disabled=historyTrack.scrollLeft<=1;
  historyNext.disabled=historyTrack.scrollLeft+historyTrack.clientWidth>=historyTrack.scrollWidth-1;
  if(document.activeElement===historyPrevious && historyPrevious.disabled && !historyNext.disabled)historyNext.focus({preventScroll:true});
  else if(document.activeElement===historyNext && historyNext.disabled && !historyPrevious.disabled)historyPrevious.focus({preventScroll:true});
  else if(historyPrevious.disabled && historyNext.disabled && (document.activeElement===historyPrevious || document.activeElement===historyNext))historyTrack.querySelector<HTMLButtonElement>('.history-open')?.focus({preventScroll:true});
}

async function rememberActiveSource(token: number): Promise<void> {
  try {
    const image=await studioCache.capture(state.sourceCanvas,state.sourceName,state.isSampleArtwork,savedSettings());
    if(token!==imageLoadToken)return;activeHistoryId=image?.id??null;await refreshHistory();
  }catch{if(token===imageLoadToken){activeHistoryId=null;historyNote.textContent='No se pudo guardar esta imagen';}}
}

function saveResultPair(id:string,settings:SavedSettings,result:VectorizationResult): Promise<void> {
  if(!studioCache.enabled)return Promise.resolve();
  const alternate={...settings,params:{...settings.params,antiGap:!settings.params.antiGap}};
  return Promise.all([studioCache.put(id,settings,result),studioCache.put(id,alternate,antiGapVariant(result,alternate.params.antiGap))]).then(()=>{
    if(!studioCache.isPersistent && id===sourceCacheId())historyNote.textContent='Temporal en esta pestaña';
  });
}

function warmBackgroundVariant(id:string,settings:SavedSettings,source:HTMLCanvasElement,revision:number,ai:HTMLCanvasElement|null,aiKey:string|null): void {
  if(!studioCache.enabled || !activeHistoryId)return;
  clearTimeout(warmTimer);
  const token=vectorizeToken;
  warmTimer=setTimeout(async()=>{
    const variantList=[{...settings,params:{...settings.params,removeBg:!settings.params.removeBg}}];
    if(settings.aiEnabled)for(const removeBg of [settings.params.removeBg,!settings.params.removeBg])variantList.push({...settings,aiEnabled:false,aiMode:'off',params:{...settings.params,removeBg}});
    let ready=false;
    try {
      for(const variant of variantList){
        if(token!==vectorizeToken || id!==sourceCacheId() || revision!==state.sourceRevision || sourceDecodePending)return;
        if(await studioCache.get(id,variant))continue;
        if(token!==vectorizeToken || id!==sourceCacheId() || revision!==state.sourceRevision || sourceDecodePending)return;
        historyNote.textContent='Preparando variantes…';
        const result=await vectorizeInBackground(source,{...variant.params,coverageRefinement:variant.aiEnabled && variant.aiMode==='coverage'},revision,variant.aiEnabled?ai:null,variant.aiEnabled?aiKey:null,undefined,true);
        if(!result)return;
        if(id===sourceCacheId() && revision===state.sourceRevision)await saveResultPair(id,variant,result);
      }
      ready=true;
    }catch{/* Speculative work never replaces a visible result. */}
    finally {
      if(token===vectorizeToken && id===sourceCacheId())historyNote.textContent=ready
        ?`Variantes listas · ${studioCache.isPersistent?'guardadas aquí':'esta pestaña'}`
        :studioCache.isPersistent?'Guardado en este navegador':'Temporal en esta pestaña';
    }
  },500);
}

// ---------- Slider Sync Helper (modern-web-guidance: slider) ----------

function syncSliderValue(slider: HTMLInputElement, formattedValueText: string): void {
  slider.style.setProperty('--attr-min', slider.min || '0');
  slider.style.setProperty('--attr-max', slider.max || '100');
  slider.style.setProperty('--control-value', slider.value);
  slider.setAttribute('aria-valuetext', formattedValueText);
}

function syncAllParameterInputsToDOM(): void {
  const p = state.params;

  const autoColors = p.colorCount <= 0;
  paramColors.value = autoColors ? String(AUTO_COLORS_SLIDER_VALUE) : String(p.colorCount);
  valColors.textContent = p.monochromeMode ? '2 (Tinta)' : autoColors ? 'Auto' : String(p.colorCount);
  paramColors.disabled = p.monochromeMode;
  syncSliderValue(paramColors, autoColors ? 'Automático' : `${paramColors.value} colores`);

  paramCurveSmoothing.value = String(p.curveSmoothing);
  valCurveSmoothing.textContent = `${p.curveSmoothing}%`;
  syncSliderValue(paramCurveSmoothing, `${p.curveSmoothing}% de suavizado`);

  paramPrecision.value = String(p.pathPrecision);
  valPrecision.textContent = `${p.pathPrecision} / 10`;
  syncSliderValue(paramPrecision, `Nivel ${p.pathPrecision} de 10`);

  paramMinArea.value = String(p.minArea);
  valMinArea.textContent = `${p.minArea} px`;
  syncSliderValue(paramMinArea, `${p.minArea} píxeles mínimos`);

  paramCornerAngle.value = String(p.cornerAngle);
  valCornerAngle.textContent = `${p.cornerAngle}°`;
  syncSliderValue(paramCornerAngle, `${p.cornerAngle} grados`);

  paramPreBlur.value = String(p.preBlur);
  valPreBlur.textContent = String(p.preBlur);
  syncSliderValue(paramPreBlur, `Suavizado nivel ${p.preBlur}`);

  optRemoveBg.checked = p.removeBg;
  comparisonStage.dataset.removeBg = String(p.removeBg);
  optAntiGap.checked = p.antiGap;
  optCheckerboard.checked = state.showCheckerboard;
  optAiUpscale.checked = state.aiEnabled;
  paramAiModel.value = state.aiMode;
  paramAiModel.disabled = !state.aiEnabled;

  const presetRadios = document.querySelectorAll<HTMLInputElement>('input[name="studio-preset"]');
  for (const radio of presetRadios) {
    radio.checked = radio.value === p.presetId;
  }
}

// ---------- Stage & Comparison Updates ----------

let wireframeBaseFrameWidth = 520;

/** Anchor the scan to the actual displayed image, including its current zoom and pan. */
function syncScanViewport(): void {
  const target = state.viewMode === 'side-by-side' ? sbsSvgContainer : artboardFrame;
  const image = target.getBoundingClientRect();
  if (image.width <= 0 || image.height <= 0) return;
  const stage = comparisonStage.getBoundingClientRect();
  scanSurface.style.left = `${image.left - stage.left - comparisonStage.clientLeft}px`;
  scanSurface.style.top = `${image.top - stage.top - comparisonStage.clientTop}px`;
  scanSurface.style.width = `${image.width}px`;
  scanSurface.style.height = `${image.height}px`;
  const viewport = (state.viewMode === 'side-by-side' ? target.parentElement! : singleViewport).getBoundingClientRect();
  const top = Math.max(0, viewport.top - stage.top - comparisonStage.clientTop);
  const left = Math.max(0, viewport.left - stage.left - comparisonStage.clientLeft);
  const right = Math.max(0, stage.right - comparisonStage.clientLeft - viewport.right);
  const bottom = Math.max(0, stage.bottom - comparisonStage.clientTop - viewport.bottom);
  scanClip.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
}

function getSplitSweepBounds(): {
  vpLeft: number;
  vpWidth: number;
  artLeft: number;
  artWidth: number;
  rangeLeft: number;
  rangeRight: number;
} {
  const vpRect = singleViewport.getBoundingClientRect();
  const vpLeft = vpRect.left + singleViewport.clientLeft;
  const vpWidth = singleViewport.clientWidth || vpRect.width;
  const artRect = artboardFrame.getBoundingClientRect();
  const artLeft = artRect.left - vpLeft;
  const artRight = artRect.right - vpLeft;
  const margin = Math.min(20, vpWidth * 0.1);
  const clampedLeft = Math.max(margin, artLeft);
  const clampedRight = Math.min(vpWidth - margin, artRight);

  if (clampedRight - clampedLeft > 40) {
    return {
      vpLeft,
      vpWidth,
      artLeft,
      artWidth: artRect.width,
      rangeLeft: clampedLeft,
      rangeRight: clampedRight,
    };
  }

  return {
    vpLeft,
    vpWidth,
    artLeft,
    artWidth: artRect.width,
    rangeLeft: margin,
    rangeRight: Math.max(margin + 40, vpWidth - margin),
  };
}

function syncSplitOverlayPosition(): void {
  if (singleViewport.hidden || singleViewport.clientWidth <= 0) {
    comparisonStage.style.setProperty('--divider-x', `${state.splitPercent}%`);
    comparisonStage.style.setProperty('--art-split-percent', `${state.splitPercent}%`);
    return;
  }

  const { artLeft, artWidth, rangeLeft, rangeRight } = getSplitSweepBounds();
  const dividerX = rangeLeft + ((rangeRight - rangeLeft) * state.splitPercent) / 100;
  const artSplitPct =
    artWidth > 1
      ? Math.max(0, Math.min(100, ((dividerX - artLeft) / artWidth) * 100))
      : state.splitPercent;

  comparisonStage.style.setProperty('--divider-x', `${dividerX.toFixed(2)}px`);
  comparisonStage.style.setProperty('--art-split-percent', `${artSplitPct.toFixed(4)}%`);
}

function updateWireframeScale(): void {
  const currentFrameWidth = artboardFrame.clientWidth || wireframeBaseFrameWidth;
  const widthCompensation = wireframeBaseFrameWidth / Math.max(120, currentFrameWidth);
  const invZoom = widthCompensation / Math.max(0.75, state.zoomScale);
  comparisonStage.style.setProperty('--xray-inv-zoom', invZoom.toFixed(4));
  comparisonStage.style.setProperty('--xray-node-scale', invZoom.toFixed(4));
  scheduleVisibleWireframeNodes();
}

function updateSplitVisuals(percent: number): void {
  const clamped = Math.max(0, Math.min(100, percent));
  state.splitPercent = clamped;
  comparisonStage.style.setProperty('--split-percent', `${clamped}%`);
  const handle=splitDividerLine.querySelector<HTMLElement>('[role="slider"]');
  handle?.setAttribute('aria-valuenow',String(Math.round(clamped)));
  syncSplitOverlayPosition();
}

function updateZoomVisuals(): void {
  comparisonStage.style.setProperty('--zoom-scale', String(state.zoomScale));
  comparisonStage.style.setProperty('--pan-x', `${state.panX}px`);
  comparisonStage.style.setProperty('--pan-y', `${state.panY}px`);
  comparisonStage.dataset.highZoom = state.zoomScale >= 2 ? 'true' : 'false';
  zoomResetBtn.textContent = `${Math.round(state.zoomScale * 100)}%`;
  updateWireframeScale();
  syncSplitOverlayPosition();
  syncScanViewport();
}

function setViewMode(mode: ViewMode): void {
  state.viewMode = mode;
  comparisonStage.dataset.viewMode = mode;

  const isSideBySide = mode === 'side-by-side';
  singleViewport.hidden = isSideBySide;
  sideBySideViewport.hidden = !isSideBySide;
  splitDividerLine.hidden = mode !== 'compare';
  syncScanViewport();
  requestAnimationFrame(syncScanViewport);

  const modeRadios = document.querySelectorAll<HTMLInputElement>('input[name="view-mode"]');
  for (const radio of modeRadios) {
    radio.checked = radio.value === mode;
  }

  if (!isSideBySide) {
    updateWireframeScale();
    syncSplitOverlayPosition();
    requestAnimationFrame(() => {
      updateWireframeScale();
      syncSplitOverlayPosition();
    });
  }
}

function drawSourceCanvases(src: HTMLCanvasElement = state.sourceCanvas): void {
  const scanScale = Math.min(1, 800 / Math.max(src.width, src.height));
  scanPreview.width = Math.max(1,Math.round(src.width*scanScale));
  scanPreview.height = Math.max(1,Math.round(src.height*scanScale));
  scanPreview.getContext('2d')?.drawImage(src,0,0,scanPreview.width,scanPreview.height);
  scanSurface.hidden = false;
  scanSurface.style.aspectRatio = `${src.width} / ${src.height}`;
  scanSurface.style.setProperty('--scan-ratio',String(src.width/src.height));
  const targets = [rasterPreviewCanvas, sbsRasterCanvas];

  // For crisp synthetic studio samples, render the "Before (Raster)" preview through a
  // 160x160 bitmap buffer so genuine pixel steps are immediately visible against the vector.
  let visualSource: HTMLCanvasElement = src;
  if (Math.max(src.width,src.height)>1600 || state.isSampleArtwork) {
    const previewMax = state.isSampleArtwork ? 160 : 1600;
    const previewScale = Math.min(1, previewMax / Math.max(src.width, src.height));
    const bw = Math.max(16, Math.round(src.width * previewScale));
    const bh = Math.max(16, Math.round(src.height * previewScale));
    const bitmapBuffer = document.createElement('canvas');
    bitmapBuffer.width = bw;
    bitmapBuffer.height = bh;
    const bctx = bitmapBuffer.getContext('2d');
    if (bctx) {
      bctx.imageSmoothingEnabled = true;
      bctx.imageSmoothingQuality = 'medium';
      bctx.drawImage(src, 0, 0, bw, bh);
      visualSource = bitmapBuffer;
    }
  }

  for (const canvas of targets) {
    canvas.width = visualSource.width;
    canvas.height = visualSource.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(visualSource, 0, 0);
    }
  }

  artboardFrame.style.setProperty('--art-aspect', `${src.width} / ${src.height}`);
  artboardFrame.style.setProperty('--art-ratio', String(src.width / src.height));
  comparisonStage.style.setProperty('--art-aspect', `${src.width} / ${src.height}`);
  comparisonStage.style.setProperty('--art-ratio', String(src.width / src.height));
  syncScanViewport();
  syncSplitOverlayPosition();
  updateWireframeScale();
  requestAnimationFrame(() => {
    syncSplitOverlayPosition();
    updateWireframeScale();
  });
}

function renderWireframeOverlay(res: VectorizationResult): void {
  const { width } = res.stats;
  wireframeOverlay.setAttribute('viewBox', `0 0 ${width} ${res.stats.height}`);

  wireframeBaseFrameWidth = artboardFrame.clientWidth || Math.max(240, Math.min(640, width));
  const unit = width / Math.max(120, wireframeBaseFrameWidth);
  const baseStroke = unit * 0.8;

  wireframeOverlay.style.setProperty('--xray-stroke-unit', `${baseStroke.toFixed(4)}px`);
  updateWireframeScale();

  const pathNodes = res.wireframePaths
    .map(
      (d) =>
        `<path class="xray-path" d="${d}" fill="none" stroke="#0066CC" stroke-width="${baseStroke.toFixed(4)}" stroke-linejoin="round"/>`
    )
    .join('');

  // Mark real circle centers with green precision crosshairs
  const circleMarkers: string[] = [];
  for (const layer of res.layers) {
    if (!layer.visible) continue;
    for (const c of layer.circles) {
      const crossArm = Math.min(unit * 2, c.r * 0.55);
      circleMarkers.push(
        '<g class="xray-center">',
        `<line class="xray-cross" x1="${(c.cx - crossArm).toFixed(2)}" y1="${c.cy.toFixed(2)}" x2="${(c.cx + crossArm).toFixed(2)}" y2="${c.cy.toFixed(2)}" stroke="#34C759" stroke-width="${baseStroke.toFixed(4)}"/>`,
        `<line class="xray-cross" x1="${c.cx.toFixed(2)}" y1="${(c.cy - crossArm).toFixed(2)}" x2="${c.cx.toFixed(2)}" y2="${(c.cy + crossArm).toFixed(2)}" stroke="#34C759" stroke-width="${baseStroke.toFixed(4)}"/>`,
        '</g>'
      );
    }
  }

  wireframeOverlay.innerHTML = `${pathNodes}${circleMarkers.join('')}<g class="xray-anchors"></g>`;
  scheduleVisibleWireframeNodes();
}

let wireframeNodesFrame = 0;
function scheduleVisibleWireframeNodes(): void {
  if (wireframeNodesFrame || state.viewMode !== 'wireframe' || !state.result) return;
  wireframeNodesFrame = requestAnimationFrame(() => {
    wireframeNodesFrame = 0;
    const res = state.result;
    const layer = wireframeOverlay.querySelector('.xray-anchors');
    if (!res || !layer || state.viewMode !== 'wireframe') return;
    const stage = comparisonStage.getBoundingClientRect();
    const art = wireframeOverlay.getBoundingClientRect();
    if (art.width < 1 || art.height < 1) return;
    const { width, height } = res.stats;
    const x0 = (stage.left - art.left - 6) * width / art.width;
    const x1 = (stage.right - art.left + 6) * width / art.width;
    const y0 = (stage.top - art.top - 6) * height / art.height;
    const y1 = (stage.bottom - art.top + 6) * height / art.height;
    const visible = res.nodes.filter(p => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1);
    const step = Math.max(1, Math.ceil(visible.length / 1400));
    const unit = width / Math.max(120, wireframeBaseFrameWidth);
    const stroke = (unit * 0.45).toFixed(3);
    const glyphs: string[] = [];
    for (let i = 0; i < visible.length; i += step) {
      const { x, y, isCorner, isCircleNode } = visible[i];
      if (isCorner) {
        const size = (unit * 2).toFixed(3);
        glyphs.push(`<rect class="xray-node xray-corner" x="${(x - unit).toFixed(2)}" y="${(y - unit).toFixed(2)}" width="${size}" height="${size}" fill="#FF3B30" stroke="#FFFFFF" stroke-width="${stroke}"/>`);
      } else {
        const r = (unit * (isCircleNode ? 1.25 : 1.05)).toFixed(3);
        glyphs.push(`<circle class="xray-node ${isCircleNode ? 'xray-circle' : 'xray-smooth'}" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${r}" fill="${isCircleNode ? '#34C759' : '#FFFFFF'}" stroke="${isCircleNode ? '#FFFFFF' : '#0066CC'}" stroke-width="${stroke}"/>`);
      }
    }
    layer.innerHTML = glyphs.join('');
  });
}

function renderSvgAndTelemetry(res: VectorizationResult): void {
  document.querySelectorAll<HTMLButtonElement>('[data-export]').forEach(button => { button.disabled = false; });
  svgRenderContainer.innerHTML = res.svgString;
  sbsSvgContainer.innerHTML = res.svgString;
  renderWireframeOverlay(res);

  const visibleLayers = res.layers.filter((l) => l.visible);
  const activePaths = visibleLayers.reduce((acc, l) => acc + l.pathCount, 0);
  const activeNodes = visibleLayers.reduce((acc, l) => acc + l.nodeCount, 0);
  const bytes = new Blob([res.svgString]).size;
  const sizeLabel = bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;

  statDimensions.textContent = `${res.stats.width} × ${res.stats.height} px`;
  const colorCount = new Set(visibleLayers.map(layer=>layer.hex)).size;
  statColors.textContent = `${colorCount} ${colorCount === 1 ? 'color' : 'colores'}`;
  statCircles.textContent = String(res.stats.circlesCount);
  statShapes.textContent = `${res.stats.ellipsesCount} / ${res.stats.ellipticArcsCount} / ${res.stats.roundRectsCount}`;
  statLines.textContent = String(res.stats.linesCount);
  statCorners.textContent = String(res.stats.cornersCount);
  statCurves.textContent = String(res.stats.curvesCount);
  statPaths.textContent = `${activePaths} / ${activeNodes}`;
  statSize.textContent = `${sizeLabel} · ${res.stats.cacheHit ? 'guardado' : `${res.stats.elapsedMs} ms`}`;

  updateCodePreview();
}

function renderPaletteList(res: VectorizationResult): void {
  paletteList.innerHTML = '';
  resetPaletteBtn.hidden = !state.paletteCustomized;

  if (res.layers.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'palette-pct';
    empty.textContent = 'Sin capas visibles con los parámetros actuales.';
    paletteList.appendChild(empty);
    return;
  }

  const groups = new Map<string, typeof res.layers>();
  for(const layer of res.layers){const members=groups.get(layer.hex)??[];members.push(layer);groups.set(layer.hex,members);}
  for (const members of groups.values()) {
    const layer = members[0];
    const li = document.createElement('li');
    li.className = `palette-chip${layer.visible ? '' : ' is-hidden'}`;

    const swatchWrap = document.createElement('div');
    swatchWrap.className = 'palette-swatch-trigger';
    swatchWrap.style.backgroundColor = layer.hex;

    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.className = 'palette-color-input';
    colorInput.value = layer.hex;
    colorInput.setAttribute('aria-label', `Editar color de capa ${layer.hex}`);

    colorInput.addEventListener('input', () => {
      const nextHex = colorInput.value.toUpperCase();
      for(const member of members)member.hex = nextHex;
      swatchWrap.style.backgroundColor = nextHex;
      hexSpan.textContent = nextHex;
      state.paletteCustomized = true;
      resetPaletteBtn.hidden = false;
      refreshSvgFromEditedLayers();
    });

    swatchWrap.appendChild(colorInput);

    const meta = document.createElement('div');
    meta.className = 'palette-meta';

    const hexSpan = document.createElement('span');
    hexSpan.className = 'palette-hex';
    hexSpan.textContent = layer.hex;

    const pctSpan = document.createElement('span');
    pctSpan.className = 'palette-pct';
    pctSpan.textContent = `${members.reduce((s,l)=>s+l.areaPercentage,0).toFixed(1)}% · ${members.reduce((s,l)=>s+l.pathCount,0)}t`;

    meta.append(hexSpan, pctSpan);

    const visBtn = document.createElement('button');
    visBtn.type = 'button';
    visBtn.className = 'palette-vis-btn';
    visBtn.setAttribute('aria-pressed', String(layer.visible));
    visBtn.title = layer.visible ? 'Ocultar capa' : 'Mostrar capa';
    visBtn.textContent = layer.visible ? '◉' : '○';

    visBtn.addEventListener('click', () => {
      layer.visible = !layer.visible;
      for(const member of members)member.visible = layer.visible;
      li.classList.toggle('is-hidden', !layer.visible);
      visBtn.setAttribute('aria-pressed', String(layer.visible));
      visBtn.textContent = layer.visible ? '◉' : '○';
      visBtn.title = layer.visible ? 'Ocultar capa' : 'Mostrar capa';
      state.paletteCustomized = true;
      resetPaletteBtn.hidden = false;
      refreshSvgFromEditedLayers();
    });

    li.append(swatchWrap, meta, visBtn);
    paletteList.appendChild(li);
  }
}

function refreshSvgFromEditedLayers(): void {
  if (!state.result) return;
  const { width, height } = state.result.stats;
  const updatedSvg = buildSvgDocument(width, height, state.result.layers, state.params.antiGap);
  state.result.svgString = updatedSvg;
  state.result.stats.svgBytes = new Blob([updatedSvg]).size;
  renderSvgAndTelemetry(state.result);
}

// ---------- Vectorization Scheduler (60 FPS requestAnimationFrame Coalescing + Local AI SR) ----------

let rafId: number | null = null;
let aiAbortController: AbortController | null = null;
let activeAiToken = 0;

function cancelActiveAiRun(): void {
  activeAiToken++;
  if (aiAbortController) {
    aiAbortController.abort();
    aiAbortController = null;
  }
}

function resolveTargetAiVariant(): AiModelVariant | null {
  if (!state.aiEnabled || state.aiMode === 'off' || state.aiMode === 'coverage') return null;
  if (state.aiMode === 'auto') {
    // Small / compressed images go through the deterministic low-res restoration inside
    // the vectorizer: on logos it beats ESRGAN (pure flat colors, no amplified JPEG
    // artifacts) and is an order of magnitude faster. ESRGAN stays available manually.
    return null;
  }
  return state.aiMode;
}

function updateAiIdleStatus(): void {
  aiSrStatus.classList.remove('is-active');
  if (!state.aiEnabled || state.aiMode === 'off') {
    aiSrStatus.textContent = 'Desactivada · Solo motor geométrico';
    return;
  }
  if (state.isSampleArtwork) {
    aiSrStatus.textContent = 'En espera · Muestra vectorial nativa';
    return;
  }
  const w = state.sourceCanvas.width;
  const h = state.sourceCanvas.height;
  if (state.aiMode === 'auto' && canRestoreArtwork(w, h)) {
    const kind = Math.max(w, h) <= LOW_RES_RESTORE_MAX_DIM ? 'low-res' : 'HD';
    aiSrStatus.classList.add('is-active');
    aiSrStatus.textContent = `Activo: Restauración ${kind} (${w}×${h} px · paleta pura + bordes sub-píxel)`;
    return;
  }
  aiSrStatus.textContent = `En espera · Imagen HD (${w}×${h} px)`;
}

let vectorizeToken = 0;
let imageLoadToken = 0;
let sourceDecodePending = false;
let backgroundOperation: 'remove'|'restore'|null = null;

function showProcessingProgress(progress: ProcessingProgress): void {
  const labels: Record<ProcessingProgress['phase'],string> = {
    edges:'Detectando bordes de la imagen…',
    background:'Eliminando fondo…', palette:'Analizando colores…',
    contours:'Reconstruyendo contornos…', fitting:'Ajustando líneas y curvas…',
    cached:'Recuperando resultado guardado…',
  };
  const prefix = backgroundOperation === 'remove' && progress.phase !== 'background' ? 'Eliminando fondo · '
    : backgroundOperation === 'restore' ? 'Restaurando fondo · ' : '';
  processingText.textContent = prefix + labels[progress.phase];
  comparisonStage.dataset.processingPhase=progress.phase;
  if (progress.edges) {
    const {width, height, y, rows, pixels} = progress.edges;
    if (scanEdges.width !== width || scanEdges.height !== height) {
      scanEdges.width = width; scanEdges.height = height;
    }
    const ctx = scanEdges.getContext('2d');
    if (ctx) {
      const strip = ctx.createImageData(width, rows);
      strip.data.set(pixels);
      ctx.putImageData(strip, 0, y);
    }
    scanCursor.hidden = false;
    scanDrawing.revealEdges(scanEdges,(y + rows) / height * 100,scanCursor);
  }
  if (progress.vectorPreview) {
    const {width, height, path} = progress.vectorPreview;
    scanVectors.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', path);
    scanVectors.append(line);
    scanSurface.dataset.drawing = 'true';
    scanDrawing.draw(line);
  }
}

function resetScanPreview(): void {
  scanDrawing.reset();
  delete scanSurface.dataset.drawing;
  delete comparisonStage.dataset.processingPhase;
  scanVectors.replaceChildren();
  scanEdges.getContext('2d')?.clearRect(0, 0, scanEdges.width, scanEdges.height);
  scanEdges.style.clipPath='inset(0 0 100% 0)';
  scanCursor.hidden = true;
  scanCursor.style.top='0%';scanCursor.style.opacity='1';
}

function beginSourceLoad(message: string): number {
  cancelWarmVariants();
  activeHistoryId=null;
  resetScanPreview();
  backgroundOperation = null;
  scanSurface.hidden=true;
  processingSummary.textContent='';
  const token = ++imageLoadToken;
  ++vectorizeToken; // A previous image must never render during the new decode.
  cancelActiveAiRun();
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  sourceDecodePending = true;
  state.result = null;
  state.aiCache = null;
  state.paletteCustomized = false;
  svgRenderContainer.replaceChildren();
  sbsSvgContainer.replaceChildren();
  wireframeOverlay.replaceChildren();
  paletteList.replaceChildren();
  codePreviewContent.textContent = '';
  resetPaletteBtn.hidden = true;
  for (const stat of [statDimensions, statColors, statCircles, statShapes, statLines,
    statCorners, statCurves, statPaths, statSize]) stat.textContent = '—';
  document.querySelectorAll<HTMLButtonElement>('[data-export]').forEach(button => { button.disabled = true; });
  comparisonStage.dataset.sourceState = 'loading';
  comparisonStage.setAttribute('aria-busy', 'true');
  processingText.textContent = message;
  processingBadge.hidden = false;
  return token;
}

function showSourceError(message: string, decodeFailed = false): void {
  resetScanPreview();
  scanSurface.hidden = true;
  sourceDecodePending = decodeFailed;
  comparisonStage.dataset.sourceState = 'error';
  comparisonStage.setAttribute('aria-busy', 'false');
  processingText.textContent = message;
  processingBadge.hidden = false;
}

/**
 * Vectorizes in a Web Worker so the UI never freezes; the processing badge stays visible
 * until the latest request finishes. Stale or superseded results are ignored.
 */
function finalizeVectorizationPass(aiCanvas: HTMLCanvasElement | null, cached?: VectorizationResult): void {
  const token = ++vectorizeToken;
  const cacheId=sourceCacheId(),configuration=effectiveCacheSettings(),source=state.sourceCanvas,revision=state.sourceRevision;
  // An unavailable upscaler produced a deterministic fallback, not a result from that model.
  if(!cached && !aiCanvas && resolveTargetAiVariant()){configuration.aiEnabled=false;configuration.aiMode='off';}
  resetScanPreview();
  processingSummary.textContent = '';
  processingBadge.hidden = !!cached;
  if(!cached){comparisonStage.dataset.sourceState='loading';comparisonStage.setAttribute('aria-busy','true');}
  scanSurface.hidden=!!cached;
  syncScanViewport();
  processingText.textContent = backgroundOperation==='remove' ? 'Eliminando fondo…'
    : backgroundOperation==='restore' ? 'Restaurando fondo…' : 'Analizando imagen…';
  const aiKey =
    aiCanvas && state.aiCache ? `${state.aiCache.sourceRevision}:${state.aiCache.variant}` : null;
  const coverageRefinement = state.aiEnabled && state.aiMode === 'coverage';
  const work=cached?Promise.resolve(cached):vectorizeInBackground(state.sourceCanvas, { ...state.params, coverageRefinement }, state.sourceRevision, aiCanvas, aiKey,
    progress => { if(token===vectorizeToken)showProcessingProgress(progress); });
  work
    .then(async (result) => {
      if (!result || token !== vectorizeToken) return;
      state.result = result;
      state.paletteCustomized = false;
      renderSvgAndTelemetry(result);
      renderPaletteList(result);
      if(!cached)void saveResultPair(cacheId,configuration,result);
      const record=historyImages.find(i=>i.id===activeHistoryId);
      if(record){record.settings=savedSettings();record.updatedAt=Date.now();void studioCache.remember(record);}
      if (coverageRefinement) {
        aiSrStatus.classList.toggle('is-active', result.stats.coverageRefined);
        aiSrStatus.textContent = result.stats.coverageRefined
          ? 'Activo: refinamiento local de bordes'
          : 'Motor geométrico · El modelo requiere un logo oscuro sobre blanco, cuadrado, de 48–80 px y sin suavizado previo';
      }
      if (!result.stats.cacheHit && scanDrawing.pending) {
        processingText.textContent = 'Resultado listo · dibujando contornos…';
        comparisonStage.dataset.processingPhase = 'preview';
        await scanDrawing.finish();
        if (token !== vectorizeToken) return;
        comparisonStage.dataset.sourceState = 'revealing';
        await scanDrawing.fadeOut(processingBadge);
        if (token !== vectorizeToken) return;
      }
      processingBadge.hidden = true;
      comparisonStage.dataset.sourceState = 'ready';
      comparisonStage.setAttribute('aria-busy', 'false');
      backgroundOperation=null;
      processingSummary.textContent = result.stats.cacheHit ? 'Resultado guardado recuperado.' : 'Imagen procesada.';
      if(!configuration.aiEnabled || !resolveTargetAiVariant() || aiCanvas)warmBackgroundVariant(cacheId,configuration,source,revision,aiCanvas,aiKey);
    })
    .catch((err) => {
      if (token !== vectorizeToken) return;
      console.error('Error al vectorizar:', err);
      showSourceError('No se pudo vectorizar la imagen. Prueba otra imagen o ajusta las opciones.');
    });
}

async function runAiThenVectorize(targetVariant: AiModelVariant): Promise<void> {
  ++vectorizeToken; // An older reveal must not dismiss a new neural-model load.
  resetScanPreview();
  cancelActiveAiRun();
  const token = activeAiToken;
  const startRevision = state.sourceRevision;
  const srcW = state.sourceCanvas.width;
  const srcH = state.sourceCanvas.height;

  const controller = new AbortController();
  aiAbortController = controller;

  processingBadge.hidden = false;
  processingText.textContent = 'Cargando IA local (ESRGAN)…';
  comparisonStage.dataset.sourceState='loading';
  comparisonStage.setAttribute('aria-busy','true');
  scanSurface.hidden=false;
  syncScanViewport();
  aiSrStatus.classList.add('is-active');
  aiSrStatus.textContent = 'Ejecutando Super-Resolución neuronal local…';

  try {
    const { runLocalSuperResolution, getAiVariantLabel } = await import('./engine/superRes');
    if (token !== activeAiToken || state.sourceRevision !== startRevision) return;

    const aiRes = await runLocalSuperResolution(state.sourceCanvas, targetVariant, {
      signal: controller.signal,
      onProgress: (pct) => {
        if (token !== activeAiToken || state.sourceRevision !== startRevision) return;
        processingText.textContent = `IA Super-Resolución… ${Math.round(pct * 100)}%`;
      },
    });

    if (token !== activeAiToken || state.sourceRevision !== startRevision) return;

    state.aiCache = {
      sourceRevision: startRevision,
      variant: aiRes.variant,
      canvas: aiRes.canvas,
      elapsedMs: aiRes.elapsedMs,
      backend: aiRes.backend,
    };

    aiSrStatus.classList.add('is-active');
    aiSrStatus.textContent = `Activo: ${getAiVariantLabel(aiRes.variant)} (${srcW}×${srcH} → ${aiRes.canvas.width}×${aiRes.canvas.height} px · ${aiRes.elapsedMs} ms · ${aiRes.backend})`;

    processingText.textContent = 'Vectorizando curvas…';
    finalizeVectorizationPass(aiRes.canvas);
  } catch (err) {
    if (controller.signal.aborted || token !== activeAiToken || state.sourceRevision !== startRevision) {
      return;
    }
    console.warn('Super-Resolución IA local omitida (fallback determinista):', err);
    aiSrStatus.classList.remove('is-active');
    aiSrStatus.textContent = 'IA local omitida · Fallback determinista activo';
    processingText.textContent = 'Vectorizando curvas…';
    finalizeVectorizationPass(null);
  } finally {
    if (token === activeAiToken) {
      aiAbortController = null;
    }
  }
}

function scheduleVectorization(): void {
  if (sourceDecodePending) return;
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(() => {
    rafId = null;
    runVectorizationNow();
  });
}

async function runVectorizationNow(): Promise<void> {
  if (sourceDecodePending) return;
  cancelWarmVariants();
  cancelActiveAiRun();
  if(studioCache.enabled){
    const token=++vectorizeToken,id=sourceCacheId(),configuration=effectiveCacheSettings();
    const cached=studioCache.peek(id,configuration)??await studioCache.get(id,configuration);
    if(token!==vectorizeToken || sourceDecodePending)return;
    if(cached){
      cancelActiveAiRun();updateAiIdleStatus();
      const variant=resolveTargetAiVariant();
      const ai=variant && state.aiCache?.variant===variant && state.aiCache.sourceRevision===state.sourceRevision?state.aiCache.canvas:null;
      finalizeVectorizationPass(ai,cached);return;
    }
  }
  const targetVariant = resolveTargetAiVariant();
  if (!targetVariant) {
    cancelActiveAiRun();
    updateAiIdleStatus();
    finalizeVectorizationPass(null);
    return;
  }

  if (
    state.aiCache &&
    state.aiCache.sourceRevision === state.sourceRevision &&
    state.aiCache.variant === targetVariant
  ) {
    cancelActiveAiRun();
    aiSrStatus.classList.add('is-active');
    finalizeVectorizationPass(state.aiCache.canvas);
    return;
  }

  void runAiThenVectorize(targetVariant);
}

// ---------- Image Loading (Samples, File Upload, Drag & Drop, Paste) ----------

async function loadSample(sampleId: string): Promise<void> {
  const loadToken=beginSourceLoad('Preparando muestra…');
  const sampleMeta = SAMPLE_ARTWORKS.find((s) => s.id === sampleId);
  state.sourceName = sampleMeta?.name ?? sampleId;
  state.sourceCanvas = generateSampleRaster(sampleId);
  state.params.localProcessing = false;
  state.sourceRevision++;
  state.aiCache = null;
  state.isSampleArtwork = true;
  state.zoomScale = 1;
  state.panX = 0;
  state.panY = 0;

  if (sampleMeta) {
    applyPreset(sampleMeta.recommendedPreset, false);
  }

  for (const btn of sampleButtonsContainer.querySelectorAll<HTMLButtonElement>('.sample-chip')) {
    btn.classList.toggle('is-active', btn.dataset.sample === sampleId);
  }

  updateZoomVisuals();
  drawSourceCanvases();
  if(studioCache.enabled){await rememberActiveSource(loadToken);if(loadToken!==imageLoadToken)return;}
  sourceDecodePending = false;
  runVectorizationNow();
}

async function loadImageFile(file: File, restored?: SavedImage): Promise<void> {
  if (!file.type.startsWith('image/')) return;
  const loadToken = beginSourceLoad('Cargando imagen…');
  const url = URL.createObjectURL(file);

  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (loadToken !== imageLoadToken) return;

    const scale = Math.min(1, 6000 / Math.max(img.naturalWidth, img.naturalHeight),
      Math.sqrt(16_000_000 / (img.naturalWidth * img.naturalHeight)));
    const targetW = Math.max(16, Math.round((img.naturalWidth || 512) * scale));
    const targetH = Math.max(16, Math.round((img.naturalHeight || 512) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No se pudo preparar la imagen');
    ctx.imageSmoothingQuality = 'high';

    ctx.drawImage(img, 0, 0, targetW, targetH);

    cancelActiveAiRun();
    state.sourceCanvas = canvas;
    state.sourceRevision++;
    state.aiCache = null;
    state.isSampleArtwork = restored?.sample??false;
    state.sourceName = file.name.replace(/\.[^.]+$/, '') || 'imagen-vectorizada';
    if(restored){
      state.sourceName=restored.name;state.params={...restored.settings.params,localProcessing:false};
      state.aiEnabled=restored.settings.aiEnabled;
      state.aiMode=Array.from(paramAiModel.options).some(o=>o.value===restored.settings.aiMode)?restored.settings.aiMode as AiUpscaleMode:'auto';
      syncAllParameterInputsToDOM();
    }
    state.zoomScale = 1;
    state.panX = 0;
    state.panY = 0;

    for (const btn of sampleButtonsContainer.querySelectorAll<HTMLButtonElement>('.sample-chip')) {
      btn.classList.remove('is-active');
    }

    updateZoomVisuals();
    drawSourceCanvases();
    if(studioCache.enabled){
      if(restored){activeHistoryId=restored.id;await studioCache.remember({...restored,updatedAt:Date.now()});await refreshHistory();}
      else await rememberActiveSource(loadToken);
      if(loadToken!==imageLoadToken)return;
    }
    sourceDecodePending = false;
    runVectorizationNow();
  } catch (error) {
    if (loadToken !== imageLoadToken) return;
    console.error('Error al cargar la imagen:', error);
    showSourceError('No se pudo abrir la imagen. Prueba otro archivo.', true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function applyPreset(presetId: PresetId, triggerVectorize = true): void {
  const preset = STUDIO_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  state.params = {
    localProcessing: state.params.localProcessing,
    presetId: preset.id,
    ...preset.params,
  };
  syncAllParameterInputsToDOM();
  if (triggerVectorize) {
    scheduleVectorization();
  }
}

// ---------- Exports & Code Preview ----------

function updateCodePreview(): void {
  if (!state.result) {
    codePreviewContent.textContent = '';
    return;
  }

  if (state.activeCodeTab === 'svg') {
    codePreviewContent.textContent = state.result.svgString;
  } else {
    codePreviewContent.textContent = buildReactComponentCode(
      state.result.stats.width,
      state.result.stats.height,
      state.result.layers,
      state.params.antiGap
    );
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportSvgFile(): void {
  if (!state.result) return;
  const svg = exportToSvg(state.result, state.params.antiGap);
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  downloadBlob(blob, `${state.sourceName}-zythos.svg`);
}

function exportPdfFile(): void {
  if (!state.result) return;
  const pdfText = exportToPdf(state.result);
  const blob = new Blob([pdfText], { type: 'application/pdf' });
  downloadBlob(blob, `${state.sourceName}-zythos.pdf`);
}

function exportEpsFile(): void {
  if (!state.result) return;
  const epsText = exportToEps(state.result);
  const blob = new Blob([epsText], { type: 'application/postscript;charset=utf-8' });
  downloadBlob(blob, `${state.sourceName}-zythos.eps`);
}

function exportDxfFile(): void {
  if (!state.result) return;
  const dxfText = exportToDxf(state.result);
  const blob = new Blob([dxfText], { type: 'application/dxf;charset=utf-8' });
  downloadBlob(blob, `${state.sourceName}-zythos.dxf`);
}

async function exportPng4xFile(): Promise<void> {
  if (!state.result) return;
  const { width, height } = state.result.stats;
  const multiplier = Math.min(4, Math.max(1, Math.floor(3840 / Math.max(width, height))));
  const outW = width * multiplier;
  const outH = height * multiplier;

  const svgBlob = new Blob([state.result.svgString], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = new Image();
    img.src = url;
    await img.decode();

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(img, 0, 0, outW, outH);
    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (pngBlob) {
      downloadBlob(pngBlob, `${state.sourceName}-zythos-${multiplier}x.png`);
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------- Interactive Stage Dragging (Before/After Split & Pan) ----------

function setupStageInteractions(): void {
  let dragMode: 'none' | 'split' | 'pan' = 'none';
  let startX = 0;
  let startY = 0;
  let startPanX = 0;
  let startPanY = 0;
  let splitDragOffset = 0;
  const canScrubAtBaseZoom = () => state.zoomScale <= 1.05 &&
    artboardFrame.getBoundingClientRect().height <= singleViewport.clientHeight + 1;

  const updateSplitFromClientX = (clientX: number) => {
    const { vpLeft, rangeLeft, rangeRight } = getSplitSweepBounds();
    const pct = ((clientX - vpLeft - rangeLeft) / (rangeRight - rangeLeft)) * 100;
    updateSplitVisuals(pct);
  };

  singleViewport.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    singleViewport.setPointerCapture(e.pointerId);
    startX = e.clientX;
    startY = e.clientY;
    startPanX = state.panX;
    startPanY = state.panY;

    const clickedDivider =
      e.target instanceof Element && e.target.closest('#split-divider-line') !== null;

    if (state.viewMode === 'compare' && (clickedDivider || !e.shiftKey)) {
      const { vpLeft, rangeLeft, rangeRight } = getSplitSweepBounds();
      const dividerClientX =
        vpLeft + rangeLeft + ((rangeRight - rangeLeft) * state.splitPercent) / 100;
      const nearDivider = clickedDivider || Math.abs(e.clientX - dividerClientX) <= 32;

      // Width-fit tall images can be panned even at 100%, including on touch screens.
      if (nearDivider || canScrubAtBaseZoom()) {
        dragMode = 'split';
        splitDragOffset = nearDivider ? e.clientX - dividerClientX : 0;
        singleViewport.style.cursor = 'ew-resize';
        updateSplitFromClientX(e.clientX - splitDragOffset);
        return;
      }
    }

    dragMode = 'pan';
    singleViewport.style.cursor = 'grabbing';
  });

  singleViewport.addEventListener('pointermove', (e) => {
    if (dragMode === 'split') {
      updateSplitFromClientX(e.clientX - splitDragOffset);
    } else if (dragMode === 'pan') {
      state.panX = startPanX + (e.clientX - startX);
      state.panY = startPanY + (e.clientY - startY);
      updateZoomVisuals();
    } else if (state.viewMode === 'compare') {
      const { vpLeft, rangeLeft, rangeRight } = getSplitSweepBounds();
      const dividerClientX =
        vpLeft + rangeLeft + ((rangeRight - rangeLeft) * state.splitPercent) / 100;
      const nearDivider =
        (e.target instanceof Element && e.target.closest('#split-divider-line') !== null) ||
        Math.abs(e.clientX - dividerClientX) <= 28;
      singleViewport.style.cursor =
        nearDivider || canScrubAtBaseZoom() ? 'ew-resize' : 'grab';
    } else {
      singleViewport.style.cursor = 'grab';
    }
  });

  const endDrag = () => {
    dragMode = 'none';
    splitDragOffset = 0;
    singleViewport.style.cursor = '';
  };
  singleViewport.addEventListener('pointerup', endDrag);
  singleViewport.addEventListener('pointercancel', endDrag);

  singleViewport.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) < 0.5) return;
      e.preventDefault();
      const oldZoom = state.zoomScale;
      const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
      const nextZoom = Math.max(0.5, Math.min(MAX_ZOOM_SCALE, Math.round(oldZoom * factor * 100) / 100));
      if (nextZoom === oldZoom) return;

      if (nextZoom <= 1) {
        state.zoomScale = nextZoom;
        state.panX = 0;
        state.panY = 0;
      } else {
        const artRect = artboardFrame.getBoundingClientRect();
        const artCenterX = artRect.left + artRect.width / 2;
        const artCenterY = artRect.top + artRect.height / 2;
        const ratio = nextZoom / oldZoom;
        state.zoomScale = nextZoom;
        state.panX = state.panX + (1 - ratio) * (e.clientX - artCenterX);
        state.panY = state.panY + (1 - ratio) * (e.clientY - artCenterY);
      }
      updateZoomVisuals();
    },
    { passive: false }
  );

  if (typeof ResizeObserver !== 'undefined') {
    const stageResizeObserver = new ResizeObserver(() => {
      updateWireframeScale();
      syncSplitOverlayPosition();
      syncScanViewport();
      updateHistoryNavigation();
    });
    stageResizeObserver.observe(singleViewport);
    stageResizeObserver.observe(artboardFrame);
    stageResizeObserver.observe(sbsSvgContainer);
    stageResizeObserver.observe(historyTrack);
  }

  // Drag & Drop File Upload
  let dragCounter = 0;
  comparisonStage.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    dropOverlay.hidden = false;
  });

  comparisonStage.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  comparisonStage.addEventListener('dragleave', () => {
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) dropOverlay.hidden = true;
  });

  comparisonStage.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    dropOverlay.hidden = true;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      void loadImageFile(file);
    }
  });

  // Clipboard Paste Support (Ctrl+V)
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          void loadImageFile(file);
          break;
        }
      }
    }
  });
}

// ---------- Native Dialog Fallback & Lifecycle (modern-web-guidance: dialog + light-dismiss) ----------

function setupDialogBehavior(): void {
  // Mandatory light-dismiss fallback for browsers without <dialog closedby="any">
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    svgCodeDialog.addEventListener('click', (event) => {
      if (event.target !== svgCodeDialog) return;
      const rect = svgCodeDialog.getBoundingClientRect();
      const isDialogContent =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (isDialogContent) return;
      svgCodeDialog.close();
    });
  }

  // Always reset returnValue on close per modern-web-guidance dialog guide
  svgCodeDialog.addEventListener('close', () => {
    svgCodeDialog.returnValue = '';
    copyStatusMsg.innerHTML = '';
  });

  tabSvgCode.addEventListener('click', () => {
    state.activeCodeTab = 'svg';
    tabSvgCode.classList.add('is-active');
    tabReactCode.classList.remove('is-active');
    tabSvgCode.setAttribute('aria-selected', 'true');
    tabReactCode.setAttribute('aria-selected', 'false');
    updateCodePreview();
  });

  tabReactCode.addEventListener('click', () => {
    state.activeCodeTab = 'react';
    tabReactCode.classList.add('is-active');
    tabSvgCode.classList.remove('is-active');
    tabReactCode.setAttribute('aria-selected', 'true');
    tabSvgCode.setAttribute('aria-selected', 'false');
    updateCodePreview();
  });

  copyCodeBtn.addEventListener('click', async () => {
    const text = codePreviewContent.textContent ?? '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      copyStatusMsg.innerHTML =
        '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true"><path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Copiado al portapapeles</span>';
    } catch {
      copyStatusMsg.innerHTML =
        '<span aria-hidden="true">⚠</span><span>No se pudo copiar automáticamente; selecciona el código manualmente.</span>';
    }
  });
}

// ---------- Event Listeners Wiring ----------

function wireEvents(): void {
  const scrollHistory=(direction:number)=>{
    const items=Array.from(historyTrack.querySelectorAll<HTMLElement>('.history-item'));
    const current=items.findIndex(item=>item.offsetLeft>=historyTrack.scrollLeft-1);
    const next=items[Math.max(0,Math.min(items.length-1,(current<0?items.length-1:current)+direction))];
    if(next)historyTrack.scrollTo({left:next.offsetLeft,behavior:scanMotionPreference.matches?'instant':'smooth'});
  };
  historyPrevious.addEventListener('click',()=>scrollHistory(-1));
  historyNext.addEventListener('click',()=>scrollHistory(1));
  let historyScrollTimer:ReturnType<typeof setTimeout>;
  const settledHistory=()=>{
    updateHistoryNavigation();
    const items=Array.from(historyTrack.querySelectorAll<HTMLElement>('.history-item'));
    const at=items.findIndex(item=>item.offsetLeft>=historyTrack.scrollLeft-1);
    if(at>=0)historyStatus.textContent=`Imagen ${at+1} de ${items.length}`;
  };
  historyTrack.addEventListener('scroll',()=>{updateHistoryNavigation();if(!('onscrollend' in historyTrack)){clearTimeout(historyScrollTimer);historyScrollTimer=setTimeout(settledHistory,120);}});
  if('onscrollend' in historyTrack)historyTrack.addEventListener('scrollend',settledHistory);
  // Sample selector
  sampleButtonsContainer.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-sample]');
    if (!btn?.dataset.sample) return;
    loadSample(btn.dataset.sample);
  });

  // File picker
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) {
      void loadImageFile(file);
      fileInput.value = '';
    }
  });

  // View mode segmented control
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="view-mode"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        setViewMode(radio.value as ViewMode);
      }
    });
  }

  splitDividerLine.querySelector('[role="slider"]')?.addEventListener('keydown', (event) => {
    const e=event as KeyboardEvent;
    if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){
      e.preventDefault();updateSplitVisuals(e.key==='Home'?0:e.key==='End'?100:state.splitPercent+(e.key==='ArrowLeft'?-5:5));
    }
  });

  // Zoom controls
  const setZoom = (nextZoom: number) => {
    const oldZoom = state.zoomScale;
    const clampedZoom = Math.max(0.5, Math.min(MAX_ZOOM_SCALE, Math.round(nextZoom * 100) / 100));
    if (clampedZoom <= 1) {
      state.panX = 0;
      state.panY = 0;
    } else if (oldZoom > 0 && clampedZoom !== oldZoom) {
      const ratio = clampedZoom / oldZoom;
      state.panX *= ratio;
      state.panY *= ratio;
    }
    state.zoomScale = clampedZoom;
    updateZoomVisuals();
  };

  zoomOutBtn.addEventListener('click', () => {
    const step = state.zoomScale > 2 ? 1 : 0.5;
    setZoom(state.zoomScale - step);
  });
  zoomInBtn.addEventListener('click', () => {
    const step = state.zoomScale >= 2 ? 1 : 0.5;
    setZoom(state.zoomScale + step);
  });
  zoomResetBtn.addEventListener('click', () => {
    state.panX = 0;
    state.panY = 0;
    setZoom(1);
  });
  zoomHdBtn.addEventListener('click', () => {
    state.panX = 0;
    state.panY = 0;
    setZoom(4);
  });
  zoomMaxBtn.addEventListener('click', () => {
    setZoom(MAX_ZOOM_SCALE);
  });

  // Studio Presets
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="studio-preset"]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        applyPreset(radio.value as PresetId, true);
      }
    });
  }

  // Parameter Range Sliders (60 FPS live updates)
  paramColors.addEventListener('input', () => {
    const v = Number(paramColors.value);
    const isAuto = v >= AUTO_COLORS_SLIDER_VALUE;
    // 0 = automatic palette: as many colors as the artwork really has
    state.params.colorCount = isAuto ? 0 : v;
    valColors.textContent = isAuto ? 'Auto' : String(v);
    syncSliderValue(paramColors, isAuto ? 'Automático' : `${v} colores`);
    scheduleVectorization();
  });

  paramCurveSmoothing.addEventListener('input', () => {
    const v = Number(paramCurveSmoothing.value);
    state.params.curveSmoothing = v;
    valCurveSmoothing.textContent = `${v}%`;
    syncSliderValue(paramCurveSmoothing, `${v}% de suavizado`);
    scheduleVectorization();
  });

  paramPrecision.addEventListener('input', () => {
    const v = Number(paramPrecision.value);
    state.params.pathPrecision = v;
    valPrecision.textContent = `${v} / 10`;
    syncSliderValue(paramPrecision, `Nivel ${v} de 10`);
    scheduleVectorization();
  });

  paramMinArea.addEventListener('input', () => {
    const v = Number(paramMinArea.value);
    state.params.minArea = v;
    valMinArea.textContent = `${v} px`;
    syncSliderValue(paramMinArea, `${v} píxeles mínimos`);
    scheduleVectorization();
  });

  paramCornerAngle.addEventListener('input', () => {
    const v = Number(paramCornerAngle.value);
    state.params.cornerAngle = v;
    valCornerAngle.textContent = `${v}°`;
    syncSliderValue(paramCornerAngle, `${v} grados`);
    scheduleVectorization();
  });

  paramPreBlur.addEventListener('input', () => {
    const v = Number(paramPreBlur.value);
    state.params.preBlur = v;
    valPreBlur.textContent = String(v);
    syncSliderValue(paramPreBlur, `Suavizado nivel ${v}`);
    scheduleVectorization();
  });

  // Checkboxes
  optRemoveBg.addEventListener('change', () => {
    backgroundOperation = optRemoveBg.checked ? 'remove' : 'restore';
    state.params.removeBg = optRemoveBg.checked;
    comparisonStage.dataset.removeBg = String(state.params.removeBg);
    scheduleVectorization();
  });

  optAntiGap.addEventListener('change', () => {
    state.params.antiGap = optAntiGap.checked;
    refreshSvgFromEditedLayers();
  });

  optCheckerboard.addEventListener('change', () => {
    state.showCheckerboard = optCheckerboard.checked;
    comparisonStage.classList.toggle('no-checkerboard', !state.showCheckerboard);
  });

  optAiUpscale.addEventListener('change', () => {
    state.aiEnabled = optAiUpscale.checked;
    paramAiModel.disabled = !state.aiEnabled;
    scheduleVectorization();
  });

  paramAiModel.addEventListener('change', () => {
    state.aiMode = paramAiModel.value as AiUpscaleMode;
    scheduleVectorization();
  });

  resetParamsBtn.addEventListener('click', () => {
    applyPreset(state.params.presetId, true);
  });

  resetPaletteBtn.addEventListener('click', () => {
    if (!state.result) return;
    for (const layer of state.result.layers) {
      layer.hex = layer.originalHex;
      layer.visible = true;
    }
    state.paletteCustomized = false;
    renderPaletteList(state.result);
    refreshSvgFromEditedLayers();
  });

  // Exports
  const positionDownloadMenu = () => {
    if (!downloadMenu.matches(':popover-open')) return;
    const anchor = downloadToggle.getBoundingClientRect();
    const viewport = window.visualViewport;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const gutter = 12;
    downloadMenu.style.maxHeight = `${Math.max(0, height - gutter * 2)}px`;
    downloadMenu.style.width = `${Math.min(252, Math.max(0, width - gutter * 2))}px`;
    const menu = downloadMenu.getBoundingClientRect();
    const position = downloadPosition(anchor, menu, { width, height, left, top });
    downloadMenu.style.left = `${position.left}px`;
    downloadMenu.style.top = `${position.top}px`;
  };
  downloadMenu.addEventListener('toggle', () => {
    downloadToggle.setAttribute('aria-expanded', String(downloadMenu.matches(':popover-open')));
    positionDownloadMenu();
  });
  downloadMenu.addEventListener('click', (event) => {
    if ((event.target as Element).closest('button[data-export]')) downloadMenu.hidePopover();
  });
  window.addEventListener('resize', positionDownloadMenu);
  window.addEventListener('scroll', positionDownloadMenu, true);
  window.visualViewport?.addEventListener('resize', positionDownloadMenu);
  window.visualViewport?.addEventListener('scroll', positionDownloadMenu);
  exportSvgBtn.addEventListener('click', exportSvgFile);
  exportPdfBtn.addEventListener('click', exportPdfFile);
  exportEpsBtn.addEventListener('click', exportEpsFile);
  exportDxfBtn.addEventListener('click', exportDxfFile);
  exportIllustratorBtn.addEventListener('click', exportPdfFile);
  exportCorelBtn.addEventListener('click', exportSvgFile);
  exportPngBtn.addEventListener('click', () => {
    void exportPng4xFile();
  });
}

// ---------- App Bootstrap ----------
const TEST_LOGO_ASSETS: Record<string, { file: string; mime: string }> = {
  aurora: { file: 'aurora_logo.jpg', mime: 'image/jpeg' },
  images: { file: 'images.png', mime: 'image/png' },
  rd_al_dia: { file: 'rd_al_dia.webp', mime: 'image/webp' },
  symbols: { file: 'symbol-pictorial-logo-examples.webp', mime: 'image/webp' },
  av: { file: 'av_28077.webp', mime: 'image/webp' },
  brand_grid: { file: 'brand_grid.webp', mime: 'image/webp' },
};
// Exercise the real decode/worker/cache path locally with the regression input.
// This fixture and route are removed from production builds.
if(import.meta.env.DEV)TEST_LOGO_ASSETS.cursor={file:'dev-tests/detail-calibration/cursor-source.jpg',mime:'image/jpeg'};

function init(): void {
  beginSourceLoad('Preparando muestra…');
  sourceDecodePending = false;
  syncAllParameterInputsToDOM();
  updateSplitVisuals(state.splitPercent);
  updateZoomVisuals();
  setViewMode('compare');
  drawSourceCanvases();
  setupStageInteractions();
  setupDialogBehavior();
  wireEvents();
  void refreshHistory();
  const query = new URLSearchParams(window.location.search);
  const presetParam = query.get('preset') as PresetId | null;
  if (presetParam && STUDIO_PRESETS.some((p) => p.id === presetParam)) {
    applyPreset(presetParam, false);
  }
  const testKey = query.get('test') ?? query.get('sample');
  const testAsset = testKey ? TEST_LOGO_ASSETS[testKey] : undefined;
  if (testAsset) {
    if (!presetParam) applyPreset('logo', false);
    void fetch(`/${testAsset.file}`)
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (blob) {
          void loadImageFile(new File([blob], testAsset.file, { type: testAsset.mime }));
        } else {
          runVectorizationNow();
        }
      })
      .catch(() => runVectorizationNow());
    return;
  }
  if(studioCache.enabled){
    sourceDecodePending=true;
    const loadToken=imageLoadToken;
    void studioCache.list().then(async images=>{
      if(loadToken!==imageLoadToken)return;
      if(images[0]){
        const image=presetParam?{...images[0],settings:{...images[0].settings,params:{...state.params}}}:images[0];
        await loadImageFile(new File([image.source],`${image.name}.png`,{type:'image/png'}),image);return;
      }
      const used=await studioCache.hasHistory();if(loadToken!==imageLoadToken)return;
      if(!used)await rememberActiveSource(loadToken);
      if(loadToken===imageLoadToken){sourceDecodePending=false;void runVectorizationNow();}
    });
  }else void runVectorizationNow();
}

init();
