/** Draw the actual fitted paths, without changing their geometry or engine timing. */
export function createScanDrawing(reducedMotion: () => boolean) {
  const active = new Set<Animation>();
  let lastStrokeStart = 0;
  let edgeValue = 0;
  let edgeTween: {animation: Animation; from: number; to: number} | null = null;
  let cursorAnimation: Animation | null = null;
  const track = (animation: Animation) => {
    active.add(animation);
    animation.finished.then(() => active.delete(animation), () => active.delete(animation));
    return animation;
  };
  const wait = async (animations: Animation[], budget: number): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(animations.map(animation => animation.finished)),
        new Promise<void>(resolve => { timer = setTimeout(resolve, budget); }),
      ]);
    } finally { clearTimeout(timer); }
  };
  return {
    revealEdges(canvas: HTMLElement, completed: number, cursor?: HTMLElement): void {
      const target = Math.max(edgeValue, Math.min(100, completed));
      let from = edgeValue;
      if (edgeTween) {
        const progress = edgeTween.animation.effect?.getComputedTiming().progress
          ?? (edgeTween.animation.playState === 'finished' ? 1 : 0);
        from = edgeTween.from + (edgeTween.to - edgeTween.from) * progress;
        edgeTween.animation.cancel();
      }
      cursorAnimation?.cancel();
      edgeValue = target;
      const clip = (value: number) => `inset(0 0 ${100 - value}% 0)`;
      canvas.style.clipPath = clip(target);
      if (cursor) {cursor.style.top = `${target}%`;cursor.style.opacity = target === 100 ? '0' : '1';}
      if (reducedMotion() || typeof canvas.animate !== 'function') {edgeTween=null;return;}
      const animation = track(canvas.animate([
        {clipPath:clip(from)}, {clipPath:clip(target)},
      ], {duration:420,easing:'ease-out'}));
      edgeTween = {animation,from,to:target};
      if (cursor && typeof cursor.animate === 'function') cursorAnimation = track(cursor.animate([
        {top:`${from}%`,opacity:1},{top:`${target}%`,opacity:target===100?0:1},
      ], {duration:420,easing:'ease-out'}));
    },
    draw(path: SVGPathElement): void {
      path.setAttribute('pathLength', '1');
      if (reducedMotion() || typeof path.animate !== 'function') return;
      const now = performance.now();
      lastStrokeStart = Math.min(Math.max(now,lastStrokeStart + 55),now + 350);
      track(path.animate([
        { strokeDasharray:'1',strokeDashoffset:'1',opacity:0,offset:0 },
        { strokeDasharray:'1',strokeDashoffset:'0.82',opacity:1,offset:0.18 },
        { strokeDasharray:'1',strokeDashoffset:'0',opacity:1,offset:1 },
      ], { duration:900,delay:lastStrokeStart-now,easing:'linear',fill:'backwards' }));
    },
    get pending(): boolean { return active.size > 0; },
    async finish(): Promise<void> {
      if (!active.size) return;
      // A suspended browser timeline must never prevent the finished SVG from appearing.
      await wait([...active],1400);
    },
    async fadeOut(overlay: HTMLElement): Promise<void> {
      if(reducedMotion() || typeof overlay.animate!=='function')return;
      const animation=track(overlay.animate([{opacity:1},{opacity:0}],{duration:180,easing:'ease-out'}));
      await wait([animation],300);
    },
    reset(): void {
      for (const animation of active) animation.cancel();
      active.clear();
      lastStrokeStart=0;edgeValue=0;edgeTween=null;cursorAnimation=null;
    },
  };
}
