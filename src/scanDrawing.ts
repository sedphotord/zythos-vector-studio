/** Draw the actual fitted paths, without changing their geometry or engine timing. */
export function createScanDrawing(reducedMotion: () => boolean) {
  const active = new Set<Animation>();
  return {
    draw(path: SVGPathElement): void {
      path.setAttribute('pathLength', '1');
      if (reducedMotion() || typeof path.animate !== 'function') return;
      const animation = path.animate([
        { strokeDasharray: '1', strokeDashoffset: '1' },
        { strokeDasharray: '1', strokeDashoffset: '0' },
      ], { duration: 650, easing: 'ease-out' });
      active.add(animation);
      animation.finished.then(() => active.delete(animation), () => active.delete(animation));
    },
    get pending(): boolean { return active.size > 0; },
    async finish(): Promise<void> {
      if (!active.size) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // A suspended browser timeline must never prevent the finished SVG from appearing.
        await Promise.race([
          Promise.allSettled([...active].map(animation => animation.finished)),
          new Promise<void>(resolve => { timer = setTimeout(resolve, 750); }),
        ]);
      } finally { clearTimeout(timer); }
    },
    reset(): void {
      for (const animation of active) animation.cancel();
      active.clear();
    },
  };
}
