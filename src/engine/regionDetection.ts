import { createCanvas, get2d, type AnyCanvas } from "./canvas";

export interface ArtworkRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Geometric grouping on light/transparent sheets; no brand names or fixed grid. */
export function detectArtworkRegions(source: AnyCanvas): ArtworkRegion[] {
  if (
    Math.max(source.width, source.height) < 900 ||
    Math.min(source.width, source.height) < 200
  )
    return [];
  const scale = Math.min(1, 1100 / Math.max(source.width, source.height));
  const w = Math.round(source.width * scale),
    h = Math.round(source.height * scale);
  const canvas = createCanvas(w, h),
    ctx = get2d(canvas, true);
  if (!ctx) return [];
  ctx.drawImage(source, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data,
    mask = new Uint8Array(w * h);
  let white = 0,
    border = 0,
    lightBorder = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const at = y * w + x,
        p = at * 4,
        min = Math.min(pixels[p], pixels[p + 1], pixels[p + 2]);
      const light = pixels[p + 3] < 64 || min >= 240;
      if (light) white++;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        border++;
        if (light) lightBorder++;
      }
      if (!light && pixels[p + 3] >= 128) mask[at] = 1;
    }
  if (white < mask.length * 0.35 || lightBorder < border * 0.85) return [];
  // Group letters horizontally and nearby stacked symbols vertically. Original
  // coverage is never deleted; isolated small marks remain in the global result.
  const grouped = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -4; dx <= 4; dx++)
          if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h)
            grouped[(y + dy) * w + x + dx] = 1;
    }
  const seen = new Uint8Array(mask.length),
    queue = new Int32Array(mask.length);
  const boxes: Array<{ x: number; y: number; right: number; bottom: number }> =
    [];
  for (let seed = 0; seed < grouped.length; seed++) {
    if (!grouped[seed] || seen[seed]) continue;
    let size = 1,
      head = 0,
      x0 = w,
      y0 = h,
      x1 = 0,
      y1 = 0,
      ink = 0;
    queue[0] = seed;
    seen[seed] = 1;
    while (head < size) {
      const at = queue[head++],
        x = at % w,
        y = Math.floor(at / w);
      if (mask[at]) {
        ink++;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
      for (const next of [
        x > 0 ? at - 1 : -1,
        x + 1 < w ? at + 1 : -1,
        y > 0 ? at - w : -1,
        y + 1 < h ? at + w : -1,
      ])
        if (next >= 0 && grouped[next] && !seen[next]) {
          seen[next] = 1;
          queue[size++] = next;
        }
    }
    if (ink < 18 || x1 - x0 < 10 || y1 - y0 < 5) continue;
    boxes.push({
      x: Math.max(0, x0 - 3),
      y: Math.max(0, y0 - 3),
      right: Math.min(w, x1 + 4),
      bottom: Math.min(h, y1 + 4),
    });
  }
  // Merge overlapping padded boxes. This prevents clipping or replacing the same
  // paths twice even when a logo contains widely spaced disconnected pieces.
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let a = 0; a < boxes.length; a++)
      for (let b = a + 1; b < boxes.length; b++) {
        const p = boxes[a],
          q = boxes[b];
        if (
          p.x < q.right &&
          q.x < p.right &&
          p.y < q.bottom &&
          q.y < p.bottom
        ) {
          p.x = Math.min(p.x, q.x);
          p.y = Math.min(p.y, q.y);
          p.right = Math.max(p.right, q.right);
          p.bottom = Math.max(p.bottom, q.bottom);
          boxes.splice(b, 1);
          changed = true;
          break outer;
        }
      }
  }
  type Box = (typeof boxes)[number];
  const separated: Box[] = [];
  const split = (box: Box, depth: number) => {
    const bw = box.right - box.x,
      bh = box.bottom - box.y;
    if (depth >= 10 || (bw <= 180 && bh <= 120)) {
      separated.push(box);
      return;
    }
    let best: { axis: "x" | "y"; at: number; score: number } | null = null;
    for (const axis of ["x", "y"] as const) {
      const length = axis === "x" ? bw : bh,
        across = axis === "x" ? bh : bw;
      if (length < 60) continue;
      let start = -1;
      for (let offset = 8; offset < length - 8; offset++) {
        let ink = 0;
        for (let other = 0; other < across; other++) {
          const x = axis === "x" ? box.x + offset : box.x + other;
          const y = axis === "y" ? box.y + offset : box.y + other;
          ink += mask[y * w + x];
        }
        if (ink <= Math.max(0, Math.floor(across * 0.006))) {
          if (start < 0) start = offset;
        } else if (start >= 0) {
          const at = Math.floor((start + offset) / 2),
            gap = offset - start;
          const score = (gap * Math.min(at, length - at)) / length;
          if (gap >= 2 && (!best || score > best.score))
            best = { axis, at, score };
          start = -1;
        }
      }
    }
    if (!best) {
      separated.push(box);
      return;
    }
    const cut = best;
    const children =
      cut.axis === "x"
        ? [
            { ...box, right: box.x + cut.at },
            { ...box, x: box.x + cut.at },
          ]
        : [
            { ...box, bottom: box.y + cut.at },
            { ...box, y: box.y + cut.at },
          ];
    for (const child of children) {
      let left = child.right,
        top = child.bottom,
        right = child.x,
        bottom = child.y,
        count = 0;
      for (let y = child.y; y < child.bottom; y++)
        for (let x = child.x; x < child.right; x++)
          if (mask[y * w + x]) {
            count++;
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x + 1);
            bottom = Math.max(bottom, y + 1);
          }
      if (count >= 18)
        split(
          {
            x: Math.max(child.x, left - 2),
            y: Math.max(child.y, top - 2),
            right: Math.min(child.right, right + 2),
            bottom: Math.min(child.bottom, bottom + 2),
          },
          depth + 1,
        );
    }
  };
  for (const box of boxes) split(box, 0);
  const regions = separated.filter(
    (b) => (b.right - b.x) * (b.bottom - b.y) < w * h * 0.32,
  );
  if (regions.length < 4 || regions.length > 96) return [];
  return regions
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((b) => {
      const x = Math.floor(b.x / scale),
        y = Math.floor(b.y / scale);
      return {
        x,
        y,
        width: Math.min(source.width - x, Math.ceil(b.right / scale) - x),
        height: Math.min(source.height - y, Math.ceil(b.bottom / scale) - y),
      };
    });
}
