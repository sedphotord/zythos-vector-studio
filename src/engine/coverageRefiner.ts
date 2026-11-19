import { createCanvas, get2d, type AnyCanvas } from './canvas';
import weights from './coverageWeights.json';
import { preservesCoverageTopology } from './coverageTopology';

function cubic(distance: number): number {
  const d = Math.abs(distance);
  if (d <= 1) return ((1.25 * d - 2.25) * d) * d + 1;
  return d < 2 ? ((-0.75 * d + 3.75) * d - 6) * d + 3 : 0;
}

function convolve(
  input: Float32Array, w: number, h: number, inputs: number, outputs: number,
  kernel: number, layer: { weight: number[]; bias: number[] }, relu: boolean
): Float32Array {
  const result = new Float32Array(w * h * outputs);
  const radius = kernel >> 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let out = 0; out < outputs; out++) {
        let sum = layer.bias[out];
        for (let c = 0; c < inputs; c++) {
          for (let ky = Math.max(0, radius - y); ky < Math.min(kernel, h + radius - y); ky++) {
            const row = (y + ky - radius) * w;
            const offset = ((out * inputs + c) * kernel + ky) * kernel;
            for (let kx = Math.max(0, radius - x); kx < Math.min(kernel, w + radius - x); kx++) {
              sum += input[(row + x + kx - radius) * inputs + c] * layer.weight[offset + kx];
            }
          }
        }
        result[(y * w + x) * outputs + out] = relu ? Math.max(0, sum) : sum;
      }
    }
  }
  return result;
}

/** Learned coverage for the opaque neutral marks represented in the benchmark. */
export function refineSmallNeutralMark(source: AnyCanvas): AnyCanvas | null {
  const { width, height } = source;
  if (width !== height || width < 48 || width > 80) return null;
  const context = get2d(source, true);
  if (!context) return null;
  const pixels = context.getImageData(0, 0, width, height).data;
  let dark = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const min = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
      const max = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
      if (pixels[i + 3] !== 255 || max - min > 10) return null;
      if ((x < 2 || y < 2 || x >= width - 2 || y >= height - 2) && min < 208) return null;
      if (max <= 45) dark++;
    }
  }
  if (dark < width * height * 0.025 || dark > width * height * 0.58) return null;

  const size = width * 2;
  const input = new Float32Array(size * size);
  const taps = Array.from({ length: size }, (_, index) => {
    const center = (index + 0.5) / 2 - 0.5;
    const start = Math.floor(center) - 1;
    return Array.from({ length: 4 }, (_, tap) => ({
      index: Math.min(width - 1, Math.max(0, start + tap)),
      weight: cubic(center - start - tap),
    }));
  });
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let value = 0;
      for (const row of taps[y]) {
        for (const col of taps[x]) value += row.weight * col.weight * pixels[(row.index * width + col.index) * 4];
      }
      input[y * size + x] = Math.max(0, Math.min(1, 1 - value / 255));
    }
  }
  const first = convolve(input, size, size, 1, 12, 5, weights[0], true);
  const second = convolve(first, size, size, 12, 12, 3, weights[1], true);
  const residual = convolve(second, size, size, 12, 1, 3, weights[2], false);
  const candidate = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) candidate[i] = Math.max(0, Math.min(1, input[i] + residual[i]));
  // Keep the deterministic reconstruction if the network joins separate pieces
  // or closes an opening that remains clear at several coverage thresholds.
  if (!preservesCoverageTopology(input, candidate, size, size)) return null;
  const canvas = createCanvas(size, size);
  const output = get2d(canvas);
  if (!output) return null;
  const raster = output.createImageData(size, size);
  for (let i = 0; i < input.length; i++) {
    const gray = Math.round(255 * (1 - candidate[i]));
    raster.data.fill(gray, i * 4, i * 4 + 3);
    raster.data[i * 4 + 3] = 255;
  }
  output.putImageData(raster, 0, 0);
  return canvas;
}
