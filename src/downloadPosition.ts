interface Bounds {
  left: number;
  right: number;
  bottom: number;
}

/** Keep the download list inside the visible viewport at any zoom level. */
export function downloadPosition(
  anchor: Bounds, menu: { width: number; height: number },
  viewport: { width: number; height: number; left: number; top: number }
): { left: number; top: number } {
  const gutter = 12;
  const { width, height, left, top } = viewport;
  const targetLeft = width > 800 && anchor.right + menu.width + gutter * 2 < left + width
    ? anchor.right + gutter : anchor.left;
  return {
    left: Math.max(left + gutter, Math.min(targetLeft, left + width - menu.width - gutter)),
    top: Math.max(top + gutter, Math.min(anchor.bottom + 8, top + height - menu.height - gutter)),
  };
}
