// Render the completed automatic result against the previous whole-sheet SVG and
// the user's actual Vectorizer export. Neither reference is consumed by production.
const fs = require("node:fs");
const { Module } = require("node:module");
const { buildSync } = require("esbuild");
const { createCanvas, loadImage } = require("@napi-rs/canvas");
const { Resvg } = require("@resvg/resvg-js");
function outlines(svg) {
  return svg
    .replace(
      / (?:stroke|stroke-width|stroke-linejoin|fill-opacity|stroke-opacity)="[^"]*"/g,
      "",
    )
    .replace(
      /<(path|circle|ellipse|rect|polygon)\b/g,
      '<$1 stroke="#1469af" stroke-width=".7" fill-opacity=".12"',
    );
}
async function image(svg) {
  return loadImage(
    new Resvg(svg, {
      background: "white",
      fitTo: { mode: "width", value: 2000 },
      font: { loadSystemFonts: false },
    })
      .render()
      .asPng(),
  );
}
async function main() {
  const before = fs.readFileSync("dev-tests/vai/current/zythos.svg", "utf8");
  const current = fs.readFileSync("dev-tests/automatic/result.svg", "utf8");
  const reference = fs.readFileSync(
    process.argv[2] || "C:/Users/Dell/Downloads/logos-reconstruido.svg",
    "utf8",
  );
  const original = await loadImage("av_28077.webp");
  const images = [
    await image(before),
    await image(current),
    await image(outlines(current)),
    await image(outlines(reference)),
  ];
  const referenceImage = await image(reference);
  const m = new Module("grid");
  m._compile(
    buildSync({
      entryPoints: ["dev-tests/logo-grid.ts"],
      bundle: true,
      platform: "node",
      format: "cjs",
      write: false,
    }).outputFiles[0].text,
    "grid.cjs",
  );
  const logos = m.exports.LOGO_GRID,
    rows = [];
  for (let page = 0; page < Math.ceil(logos.length / 16); page++) {
    const group = logos.slice(page * 16, page * 16 + 16),
      proof = createCanvas(1200, 50 + group.length * 150),
      ctx = proof.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, proof.width, proof.height);
    ctx.fillStyle = "#18314a";
    ctx.font = "bold 16px Arial";
    [
      "Anterior, lámina",
      "Automático",
      "Automático: esquemas",
      "Vectorizer: esquemas",
    ].forEach((s, i) => ctx.fillText(s, i * 300 + 10, 26));
    for (const [row, [name, x0, y0, x1, y1]] of group.entries()) {
      const x = Math.round((x0 / 650) * 2000),
        y = Math.round((y0 / 366) * 1125),
        w = Math.round((x1 / 650) * 2000) - x,
        h = Math.round((y1 / 366) * 1125) - y;
      ctx.fillStyle = "#18314a";
      ctx.font = "14px Arial";
      ctx.fillText(name, 10, 50 + row * 150 + 14);
      for (const [col, im] of images.entries()) {
        const factor = Math.min(278 / w, 120 / h);
        ctx.drawImage(
          im,
          x,
          y,
          w,
          h,
          col * 300 + 10,
          72 + row * 150,
          w * factor,
          h * factor,
        );
      }
      const pixels = [];
      for (const im of [images[0], images[1], referenceImage]) {
        const c = createCanvas(w, h),
          t = c.getContext("2d");
        t.fillStyle = "white";
        t.fillRect(0, 0, w, h);
        t.drawImage(im, x, y, w, h, 0, 0, w, h);
        pixels.push(t.getImageData(0, 0, w, h).data);
      }
      const error = (p) => {
        let sum = 0;
        for (let i = 0; i < p.length; i += 4)
          for (let c = 0; c < 3; c++)
            sum += Math.abs(p[i + c] - pixels[2][i + c]);
        return sum / ((p.length / 4) * 3);
      };
      rows.push({
        name,
        before: error(pixels[0]),
        automatic: error(pixels[1]),
      });
    }
    fs.writeFileSync(
      `dev-tests/automatic/comparison-${page + 1}.png`,
      proof.toBuffer("image/png"),
    );
  }
  const complete = rows.slice(0, 64),
    summary = {
      cases: complete.length,
      beforeMean: complete.reduce((s, r) => s + r.before, 0) / complete.length,
      automaticMean:
        complete.reduce((s, r) => s + r.automatic, 0) / complete.length,
      improved: complete.filter((r) => r.automatic < r.before - 0.01).length,
      worsened: complete.filter((r) => r.automatic > r.before + 0.01).length,
    };
  fs.writeFileSync(
    "dev-tests/automatic/reference-comparison.json",
    JSON.stringify({ summary, rows }, null, 2) + "\n",
  );
  console.log(JSON.stringify(summary));
  console.log(
    JSON.stringify(
      complete.filter((r) => Math.abs(r.automatic - r.before) > 0.05),
    ),
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
