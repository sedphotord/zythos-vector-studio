const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Module } = require("node:module");
const { buildSync } = require("esbuild");
const { createCanvas, loadImage } = require("@napi-rs/canvas");
const { Resvg } = require("@resvg/resvg-js");
global.OffscreenCanvas = function (w, h) {
  return createCanvas(w, h);
};
function load(path) {
  const m = new Module(path);
  m._compile(
    buildSync({
      entryPoints: [path],
      bundle: true,
      platform: "node",
      format: "cjs",
      write: false,
    }).outputFiles[0].text,
    path + ".cjs",
  );
  return m.exports;
}
const params = {
  presetId: "logo",
  colorCount: 0,
  curveSmoothing: 70,
  pathPrecision: 8,
  minArea: 8,
  cornerAngle: 50,
  preBlur: 0,
  removeBg: true,
  antiGap: true,
  monochromeMode: false,
};
async function main() {
  const { createCachedVectorizer } = load("src/engine/cachedVectorizer.ts");
  const { vectorizeProfileSourceCanvas: vectorizeSourceCanvas } = load("src/engine/profileEngine.ts");
  const pipeline = createCachedVectorizer();
  // A sheet of independent logos, each with a counter hole and a separate piece.
  const source = createCanvas(1200, 800);
  const ctx = source.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 1200, 800);
  for (let i = 0; i < 6; i++) {
    const x = 40 + (i % 3) * 400,
      y = 50 + Math.floor(i / 3) * 400;
    ctx.fillStyle = ["#1268b4", "#b52224", "#255c2a"][i % 3];
    ctx.beginPath();
    ctx.arc(x + 90, y + 100, 65, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "white";
    ctx.beginPath();
    ctx.arc(x + 90, y + 100, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#242424";
    ctx.fillRect(x + 180, y + 40, 45, 120);
    ctx.fillRect(x + 230, y + 40, 45, 120);
  }
  const events = [];
  const result = await pipeline(source, params, 1, null, (p) => events.push(p));
  assert.equal(result.stats.detectedRegions, undefined, "per-logo analysis must not run");
  assert.equal(result.stats.locallyProcessedRegions, undefined);
  assert.ok(events.some((p) => p.phase === "background"));
  assert.ok(events.every((p) => !["region", "decision", "composing", "detecting"].includes(p.phase)));
  // The cached pipeline must equal the plain whole-image engine.
  assert.equal(result.svgString, vectorizeSourceCanvas(source, params).svgString, "result differs from whole-image processing");
  const rendered = new Resvg(result.svgString, { background: "white" }).render();
  assert.equal(rendered.width, 1200);
  assert.equal(rendered.height, 800);
  for (let i = 0; i < 6; i++) {
    const x = 40 + (i % 3) * 400,
      y = 50 + Math.floor(i / 3) * 400;
    assert.ok(rendered.pixels[((y + 100) * 1200 + x + 90) * 4] >= 245, "a counter hole closed");
    assert.ok(rendered.pixels[((y + 70) * 1200 + x + 200) * 4] < 100, "a separate piece was lost");
  }
  await assert.rejects(
    () => createCachedVectorizer()(source, params, 1, null, () => {}, () => true),
    { name: "AbortError" },
  );
  // Mutating the UI copy must never poison cached original colors.
  result.layers[0].hex = "#ABCDEF";
  const cacheEvents = [];
  const cached = await pipeline(source, { ...params }, 1, null, (p) => cacheEvents.push(p));
  assert.equal(cached.stats.cacheHit, true);
  assert.notEqual(cached.layers[0].hex, "#ABCDEF");
  assert.deepEqual(cacheEvents.map((p) => p.phase), ["cached"]);
  const withBg = await pipeline(source, { ...params, removeBg: false }, 1);
  assert.equal(new Resvg(withBg.svgString).render().pixels[3], 255);
  assert.equal((await pipeline(source, params, 1)).stats.cacheHit, true, "removing background again recomputed the image");
  assert.equal((await pipeline(source, { ...params, removeBg: false }, 1)).stats.cacheHit, true, "restoring background again recomputed the image");
  assert.equal((await pipeline(source, params, 2)).stats.cacheHit, false, "new source revision reused a stale result");
  const limited = await pipeline(source, { ...params, colorCount: 2 }, 2);
  assert.ok(new Set(limited.layers.map((l) => l.hex)).size <= 2, "palette limit exceeded");
  console.log("Verified whole-image processing without per-logo analysis, holes/pieces, phase events and both background caches.");
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
