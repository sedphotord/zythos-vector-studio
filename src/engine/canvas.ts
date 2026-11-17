/**
 * Canvas helpers that work both on the main thread (HTMLCanvasElement) and inside a
 * Web Worker (OffscreenCanvas), so the whole engine can run off the UI thread.
 */
export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
export type Any2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function createCanvas(width: number, height: number): AnyCanvas {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  }
  return new OffscreenCanvas(width, height);
}

export function get2d(canvas: AnyCanvas, willReadFrequently = false): Any2D | null {
  // Both canvas kinds expose the same 2D API; the cast only satisfies the union typing.
  return (canvas as HTMLCanvasElement).getContext('2d', { willReadFrequently }) as Any2D | null;
}
