import { createCanvas, get2d, type AnyCanvas } from './canvas';

export interface ScanEdges {
  width: number;
  height: number;
  y: number;
  rows: number;
  pixels: Uint8ClampedArray;
}

/** A bounded, display-only Sobel pass. It never changes the pixels used by either engine. */
export async function scanImageEdges(
  source: AnyCanvas,
  emit: (edges: ScanEdges) => void,
  check: () => void,
): Promise<void> {
  const scale = Math.min(1, 512 / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const canvas = createCanvas(width, height);
  const ctx = get2d(canvas, true);
  if (!ctx) return;
  ctx.drawImage(source, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const channels = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const alpha = data[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) channels[i * 4 + c] = data[i * 4 + c] * alpha + 255 * (1 - alpha);
    channels[i * 4 + 3] = data[i * 4 + 3];
  }
  // Send actual completed row strips, keeping messages small and cancellation responsive.
  for (let y = 0; y < height; y += 48) {
    check();
    const rows = Math.min(48, height - y);
    const pixels = new Uint8ClampedArray(width * rows * 4);
    const at = (x: number, yy: number, c: number) => channels[(Math.max(0, Math.min(height - 1, yy)) * width + Math.max(0, Math.min(width - 1, x))) * 4 + c];
    for (let yy = y; yy < y + rows; yy++) for (let x = 0; x < width; x++) {
      let magnitude = 0;
      for (let c = 0; c < 4; c++) {
        const gx = -at(x - 1, yy - 1, c) + at(x + 1, yy - 1, c) - 2 * at(x - 1, yy, c) + 2 * at(x + 1, yy, c) - at(x - 1, yy + 1, c) + at(x + 1, yy + 1, c);
        const gy = -at(x - 1, yy - 1, c) - 2 * at(x, yy - 1, c) - at(x + 1, yy - 1, c) + at(x - 1, yy + 1, c) + 2 * at(x, yy + 1, c) + at(x + 1, yy + 1, c);
        magnitude = Math.max(magnitude, Math.hypot(gx, gy));
      }
      const i = ((yy - y) * width + x) * 4;
      pixels[i] = 110; pixels[i + 1] = 213; pixels[i + 2] = 247;
      pixels[i + 3] = Math.max(0, Math.min(255, (magnitude - 20) * 1.4));
    }
    emit({ width, height, y, rows, pixels });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  check();
}
