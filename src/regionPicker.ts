export interface Region { x: number; y: number; width: number; height: number }

export function clampRegion(region: Region, width: number, height: number): Region {
  const x = Math.max(0, Math.min(width-1, Math.round(region.x) || 0));
  const y = Math.max(0, Math.min(height-1, Math.round(region.y) || 0));
  return { x, y, width: Math.max(1, Math.min(width-x, Math.round(region.width) || 1)),
    height: Math.max(1, Math.min(height-y, Math.round(region.height) || 1)) };
}

export function setupRegionPicker(options: {
  size: () => { width: number; height: number };
  active: (active: boolean) => void;
  apply: (region: Region) => void;
  restore: () => void;
}) {
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const stage = get('comparison-stage'), overlay = get('region-overlay'), box = get('region-selection');
  const fields = get('region-fields'), select = get<HTMLButtonElement>('region-select');
  const apply = get<HTMLButtonElement>('region-apply'), restore = get<HTMLButtonElement>('region-restore');
  const keys = ['x', 'y', 'width', 'height'] as const;
  const inputs = keys.map(key => get<HTMLInputElement>('region-'+key));
  let active = false, region: Region = { x: 0, y: 0, width: 1, height: 1 };
  let origin: { x: number; y: number } | null = null;
  let pointer: number | null = null;
  function update() {
    const {width,height} = options.size();
    region = clampRegion(region,width,height);
    keys.forEach((key,i) => { inputs[i].value = String(region[key]); });
    box.style.left = `${region.x/width*100}%`; box.style.top = `${region.y/height*100}%`;
    box.style.width = `${region.width/width*100}%`; box.style.height = `${region.height/height*100}%`;
    apply.disabled = region.width < 8 || region.height < 8;
  }
  function cancel() {
    if (!active) return;
    active = false; origin = null; pointer = null;
    stage.dataset.regionSelecting = 'false'; fields.hidden = true; overlay.hidden = true;
    select.setAttribute('aria-expanded','false');
    options.active(false);
  }
  select.addEventListener('click', () => {
    if (active) { cancel(); return; }
    const size = options.size();
    region = { x: size.width*.25, y: size.height*.25, width: size.width*.5, height: size.height*.5 };
    active = true; options.active(true);
    stage.dataset.regionSelecting = 'true'; fields.hidden = false; overlay.hidden = false;
    select.setAttribute('aria-expanded','true'); update();
    inputs[0].focus();
  });
  get('region-cancel').addEventListener('click', cancel);
  restore.addEventListener('click', () => { cancel(); options.restore(); });
  apply.addEventListener('click', () => {
    if (!active || apply.disabled) return;
    const selected = { ...region }; cancel(); options.apply(selected);
  });
  inputs.forEach((input,i) => input.addEventListener('change', () => {
    region[keys[i]] = input.valueAsNumber; update();
  }));
  const position = (event: PointerEvent) => {
    const bounds = overlay.getBoundingClientRect(), size = options.size();
    return { x: Math.max(0,Math.min(size.width,(event.clientX-bounds.left)/Math.max(1,bounds.width)*size.width)),
      y: Math.max(0,Math.min(size.height,(event.clientY-bounds.top)/Math.max(1,bounds.height)*size.height)) };
  };
  overlay.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointer !== null) return;
    event.preventDefault(); event.stopPropagation();
    pointer = event.pointerId; origin = position(event);
    overlay.setPointerCapture(event.pointerId);
    region = { ...origin, width: 1, height: 1 }; update();
  });
  const move = (event: PointerEvent) => {
    if (!origin || pointer !== event.pointerId) return;
    event.stopPropagation(); const end = position(event);
    region = { x: Math.min(origin.x,end.x), y: Math.min(origin.y,end.y),
      width: Math.abs(end.x-origin.x), height: Math.abs(end.y-origin.y) }; update();
  };
  overlay.addEventListener('pointermove', move);
  overlay.addEventListener('pointerup', event => {
    move(event);
    if (pointer === event.pointerId) { origin = null; pointer = null; }
  });
  overlay.addEventListener('pointercancel', () => { origin = null; pointer = null; });
  overlay.addEventListener('lostpointercapture', () => { origin = null; pointer = null; });
  document.addEventListener('keydown', event => { if (active && event.key === 'Escape') cancel(); });
  return { cancel, cropped(value: boolean) { restore.hidden = !value; } };
}
