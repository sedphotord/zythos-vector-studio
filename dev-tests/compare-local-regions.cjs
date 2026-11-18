// Compare the same source pixels traced as a full sheet and as independent crops.
const fs = require('node:fs');
const { Module } = require('node:module');
const { buildSync } = require('esbuild');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { Resvg } = require('@resvg/resvg-js');
function load(path) { const m = new Module(path); m._compile(buildSync({ entryPoints: [path], bundle: true,
  write: false, platform: 'node', format: 'cjs' }).outputFiles[0].text, path+'.cjs'); return m.exports; }
global.OffscreenCanvas = function(w, h) { return createCanvas(w,h); };
const params = { presetId: 'logo', colorCount: 0, curveSmoothing: 70, pathPrecision: 8, minArea: 8,
  cornerAngle: 50, preBlur: 0, removeBg: true, antiGap: true, monochromeMode: false };
const names = ['Samsung', 'Colgate', 'Zara', 'Dell', 'Thomson Reuters', 'Citi', 'Oracle', 'Cartier'];
async function raster(svg, width) { return loadImage(new Resvg(svg, { background:'white',
  fitTo:{ mode:'width', value:width }, font:{loadSystemFonts:false} }).render().asPng()); }
function difference(a, b) {
  let error = 0;
  for(let p=0;p<a.length;p+=4) for(let c=0;c<3;c++) error += Math.abs(a[p+c]-b[p+c]);
  return error/(a.length/4*3);
}
async function main() {
  const input = await loadImage('av_28077.webp');
  const canvas = createCanvas(input.width,input.height); canvas.getContext('2d').drawImage(input,0,0);
  const {vectorizeSourceCanvas}=load('src/engine/vectorizer.ts');
  const whole = vectorizeSourceCanvas(canvas, params);
  const rendered = await raster(whole.svgString,input.width);
  const reference = await raster(fs.readFileSync(process.argv[2] || 'C:/Users/Dell/Downloads/logos-reconstruido.svg','utf8'),input.width);
  const grid = load('dev-tests/logo-grid.ts').LOGO_GRID.filter(row=>names.includes(row[0]));
  const proof=createCanvas(1600,60+grid.length*270),ctx=proof.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,proof.width,proof.height);
  ctx.fillStyle='#17324a';ctx.font='bold 19px Arial';
  ['Original','Lámina completa','Región aislada','Vectorizer SVG'].forEach((s,i)=>ctx.fillText(s,i*400+12,30));
  const rows=[];
  for(const [index,[name,x0,y0,x1,y1]] of grid.entries()) {
    const x=Math.round(x0/650*input.width), y=Math.round(y0/366*input.height);
    const w=Math.round(x1/650*input.width)-x,h=Math.round(y1/366*input.height)-y;
    const crop=createCanvas(w,h);crop.getContext('2d').drawImage(input,x,y,w,h,0,0,w,h);
    const local=vectorizeSourceCanvas(crop,{...params,localProcessing:true});
    const localRaster=await raster(local.svgString,w);
    const data=[];
    for(const [col,image] of [input,rendered,localRaster,reference].entries()) {
      const tile=createCanvas(w,h),t=tile.getContext('2d');
      t.fillStyle='white';t.fillRect(0,0,w,h);
      if(col===2)t.drawImage(image,0,0,w,h);else t.drawImage(image,x,y,w,h,0,0,w,h);
      data.push(t.getImageData(0,0,w,h).data);
      const scale=Math.min(374/w,220/h);
      ctx.drawImage(tile,col*400+12,60+index*270+25,w*scale,h*scale);
    }
    ctx.fillStyle='#17324a';ctx.font='16px Arial';ctx.fillText(name,12,60+index*270+15);
    rows.push({name,wholeReferenceMae:difference(data[1],data[3]),localReferenceMae:difference(data[2],data[3]),
      wholeSourceMae:difference(data[1],data[0]),localSourceMae:difference(data[2],data[0]),
      wholeNodes:whole.nodes.filter(n=>n.x>=x&&n.x<x+w&&n.y>=y&&n.y<y+h).length, localNodes:local.stats.totalNodes});
    console.log(JSON.stringify(rows[rows.length-1]));
  }
  fs.mkdirSync('dev-tests/regions',{recursive:true});
  fs.writeFileSync('dev-tests/regions/isolated-comparison.json',JSON.stringify(rows,null,2)+'\n');
  fs.writeFileSync('dev-tests/regions/isolated-comparison.png',proof.toBuffer('image/png'));
}
main().catch(e=>{console.error(e);process.exitCode=1});
