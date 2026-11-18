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
  const {
    createAutomaticVectorizer,
    composeSelectedRegions,
    vectorPathBounds,
  } = load("src/engine/automaticVectorizer.ts");
  const cubic = vectorPathBounds([
    { type: "M", x: 0, y: 0 },
    { type: "C", x1: 100, y1: -100, x2: 200, y2: 100, x: 300, y: 0 },
  ]);
  assert.ok(
    Math.abs(cubic.y + 28.8675134595) < 1e-8,
    "cubic bounds incorrectly used its control polygon",
  );
  assert.ok(Math.abs(cubic.height - 57.735026919) < 1e-8);
  const { vectorizeSourceCanvas } = load("src/engine/vectorizer.ts");
  const pipeline = createAutomaticVectorizer();
  const source = createCanvas(1200, 800),
    ctx = source.getContext("2d");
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
  assert.ok(
    result.stats.detectedRegions >= 4,
    "independent logos were not detected",
  );
  assert.equal(
    new Set(result.layers.map((l) => l.id)).size,
    result.layers.length,
    "recomposed layer IDs collide",
  );
  const rendered = new Resvg(result.svgString, {
    background: "white",
  }).render();
  assert.equal(rendered.width, 1200);
  assert.equal(rendered.height, 800);
  for (let i = 0; i < 6; i++) {
    const x = 40 + (i % 3) * 400,
      y = 50 + Math.floor(i / 3) * 400;
    const center = ((y + 100) * 1200 + x + 90) * 4;
    assert.ok(rendered.pixels[center] >= 245, "recomposition closed a hole");
    assert.ok(
      rendered.pixels[((y + 70) * 1200 + x + 200) * 4] < 100,
      "recomposition lost a separate piece",
    );
  }
  assert.ok(events.some((p) => p.phase === "background"));
  assert.ok(events.some((p) => p.phase === "region" && p.region));
  assert.ok(events.some((p) => p.phase === "composing"));
  const base = vectorizeSourceCanvas(source, params);
  const crop = createCanvas(300, 230);
  crop.getContext("2d").drawImage(source, 40, 50, 300, 230, 0, 0, 300, 230);
  const local = vectorizeSourceCanvas(crop, {
    ...params,
    localProcessing: true,
  });
  for (const layer of local.layers)
    if (layer.rgb[2] > 100) {
      layer.hex = "#19AA55";
      layer.rgb = [25, 170, 85];
    }
  const recomposed = composeSelectedRegions(
    base,
    [{ box: { x: 40, y: 50, width: 300, height: 230 }, result: local }],
    true,
  );
  const colored = new Resvg(recomposed.svgString, {
    background: "white",
  }).render().pixels;
  assert.ok(
    colored[(150 * 1200 + 80) * 4 + 1] > 120,
    "selected region did not replace the original paths",
  );
  assert.ok(
    colored[(150 * 1200 + 480) * 4] > 100,
    "recomposition changed an unselected region",
  );
  assert.equal(
    colored[(150 * 1200 + 130) * 4],
    255,
    "translated local hole was lost",
  );
  assert.equal(
    new Set(recomposed.layers.map((l) => l.id)).size,
    recomposed.layers.length,
  );
  assert.equal(
    recomposed.stats.circlesCount,
    recomposed.layers.reduce((s, l) => s + l.circles.length, 0),
  );
  const {exportToDxf,exportToPdf,exportToEps}=load('src/engine/exporters.ts');
  const dxf=exportToDxf(recomposed);
  const circleEntities=(dxf.match(/\nCIRCLE\n/g)??[]).length;
  const polylineEntities=(dxf.match(/\nLWPOLYLINE\n/g)??[]).length;
  assert.equal(circleEntities,recomposed.stats.circlesCount);
  assert.equal(circleEntities+polylineEntities,recomposed.stats.totalPaths,'recomposition duplicated circles as polygons in DXF');
  assert.ok(exportToPdf(recomposed).includes('f*'),'composed PDF lost even-odd fills');
  assert.ok(exportToEps(recomposed).includes('eofill'),'composed EPS lost even-odd fills');
  await assert.rejects(
    () =>
      createAutomaticVectorizer()(
        source,
        params,
        1,
        null,
        () => {},
        () => true,
      ),
    { name: "AbortError" },
  );
  // Mutating the UI copy must never poison cached original colors.
  result.layers[0].hex = "#ABCDEF";
  const cacheEvents = [];
  const cached = await pipeline(source, { ...params }, 1, null, (p) =>
    cacheEvents.push(p),
  );
  assert.equal(cached.stats.cacheHit, true);
  assert.notEqual(cached.layers[0].hex, "#ABCDEF");
  assert.deepEqual(
    cacheEvents.map((p) => p.phase),
    ["cached"],
  );
  const withBg = await pipeline(source, { ...params, removeBg: false }, 1);
  const alpha = new Resvg(withBg.svgString).render().pixels[3];
  assert.equal(alpha, 255);
  assert.equal(
    (await pipeline(source, params, 1)).stats.cacheHit,
    true,
    "removing background again recomputed the image",
  );
  assert.equal(
    (await pipeline(source, { ...params, removeBg: false }, 1)).stats.cacheHit,
    true,
    "restoring background again recomputed the image",
  );
  assert.equal(
    (await pipeline(source, params, 2)).stats.cacheHit,
    false,
    "new source revision reused a stale result",
  );
  const limited = await pipeline(source, { ...params, colorCount: 2 }, 2);
  assert.ok(
    new Set(limited.layers.map((l) => l.hex)).size <= 2,
    "automatic regions exceeded the explicit image palette limit",
  );
  console.log(
    "Verified automatic detection, recomposition, original holes/pieces, live phase events and both background caches.",
  );
  if (process.argv.includes("--sheet")) {
    const im = await loadImage("av_28077.webp"),
      canvas = createCanvas(im.width, im.height);
    canvas.getContext("2d").drawImage(im, 0, 0);
    let last = 0;
    const output = await createAutomaticVectorizer()(
      canvas,
      params,
      1,
      null,
      (p) => {
        if (p.phase === "region" && p.current !== last) {
          last = p.current;
          if (last % 10 === 0) console.log(`Region ${last}/${p.total}`);
        }
      },
    );
    fs.mkdirSync("dev-tests/automatic", { recursive: true });
    fs.writeFileSync("dev-tests/automatic/result.svg", output.svgString);
    fs.writeFileSync(
      "dev-tests/automatic/stats.json",
      JSON.stringify(output.stats, null, 2) + "\n",
    );
    fs.writeFileSync(
      "dev-tests/automatic/result.png",
      new Resvg(output.svgString, {
        background: "white",
        fitTo: { mode: "width", value: 2000 },
      })
        .render()
        .asPng(),
    );
    console.log(
      JSON.stringify({
        detected: output.stats.detectedRegions,
        local: output.stats.locallyProcessedRegions,
        nodes: output.stats.totalNodes,
        ms: output.stats.elapsedMs,
      }),
    );
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
