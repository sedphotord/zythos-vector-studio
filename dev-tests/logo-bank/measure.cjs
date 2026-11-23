const fs = require('node:fs');
const path = require('node:path');
const {Module} = require('node:module');
const {buildSync} = require('esbuild');
const {Resvg} = require('@resvg/resvg-js');
const {createCanvas,loadImage} = require('@napi-rs/canvas');
const {edgeMetrics} = require('../edge-metrics.cjs');
global.Path2D=require('@napi-rs/canvas').Path2D;
global.OffscreenCanvas = function(w,h){return createCanvas(w,h)};
const built = buildSync({stdin:{contents:"export {vectorizeProfileSourceCanvas as run} from './src/engine/profileEngine'; export {STUDIO_PRESETS} from './src/engine/presets'; export {vectorizeSourceCanvas as classic} from './src/engine/classic/vectorizer';",resolveDir:path.resolve(__dirname,'../..')},bundle:true,platform:'node',write:false,format:'cjs'});
const engine=new Module(__filename);
engine._compile(built.outputFiles[0].text,__filename+'.bundle.cjs');
const {run,STUDIO_PRESETS}=engine.exports;
async function main(){
  const bank=require('./manifest.json');
  const [split='calibration',limit='200',sizeArg='80',variant='white',paletteArg='0']=process.argv.slice(2);
  const size=Number(sizeArg),v=bank.variants.find(item=>item.id===variant);
  const palette=Number(paletteArg);
  if(!Number.isInteger(palette) || palette<0 || palette===1 || palette>32)throw Error('Invalid palette size');
  const id=process.argv.find(arg=>arg.startsWith('--id='))?.slice(5);
  const rows=bank.logos.filter(row=>row.split===split && (!id || row.id===id)).slice(0,Number(limit));
  if(!rows.length || !bank.sizes.includes(size) || !v)throw Error('Invalid split, count, size or variant');
  const proof=process.argv.includes('--proof') ? createCanvas(800, rows.length*205+32) : null;
  const proofCtx=proof?.getContext('2d');
  if(proofCtx){
    proofCtx.fillStyle='white';proofCtx.fillRect(0,0,proof.width,proof.height);
    proofCtx.font='16px Arial';proofCtx.fillStyle='#17232e';
    ['Referencia SVG','Entrada','Vector','Rayos X'].forEach((label,i)=>proofCtx.fillText(label,12+200*i,23));
  }
  for(const [index,row] of rows.entries()){
    const image=await loadImage(path.join(__dirname,'inputs',split,row.id,size+'-'+variant+(v.jpeg?'.jpg':'.png')));
    const source=createCanvas(size,size);
    source.getContext('2d').drawImage(image,0,0);
    const inkExperiment=process.argv.includes('--recover-ink') || process.argv.includes('--detect-ink');
    const prepared=inkExperiment?require('./recover-ink.cjs').recoverInk(source,createCanvas):source;
    const detectInk=process.argv.includes('--detect-ink');
    const singleHue=process.argv.includes('--single-hue') && require('./single-hue.cjs').singleHue(source);
    const trace=process.argv.includes('--baseline')?engine.exports.classic:run;
    const result=trace(detectInk?source:prepared,{...STUDIO_PRESETS.find(p=>p.id==='logo').params,presetId:'logo',removeBg:process.argv.includes('--without-bg'),colorCount:singleHue || (detectInk && prepared!==source)?2:palette});
    const width=256;
    const output=new Resvg(result.svgString,{background:'white',font:{loadSystemFonts:false},fitTo:{mode:'width',value:width}}).render().pixels;
    const original=await loadImage(new Resvg(fs.readFileSync(path.join(__dirname,row.ref)),{font:{loadSystemFonts:false},fitTo:{mode:'width',value:640}}).render().asPng());
    const target=createCanvas(width,width),ctx=target.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,width,width);
    const factor=width*(1-2*v.margin)/Math.max(original.width,original.height);
    const w=original.width*factor,h=original.height*factor;
    ctx.drawImage(original,(width-w)/2,(width-h)/2,w,h);
    const pixels=ctx.getImageData(0,0,width,width).data;
    if(proofCtx){
      const top=32+index*205;
      proofCtx.drawImage(target,5,top,180,180);
      proofCtx.drawImage(source,205,top,180,180);
      const render=async svg=>loadImage(new Resvg(svg,{font:{loadSystemFonts:false},fitTo:{mode:'width',value:360}}).render().asPng());
      proofCtx.drawImage(await render(result.svgString),405,top,180,180);
      const paths=result.wireframePaths.map(d=>'<path d="'+d+'" fill="none" stroke="#286c97" stroke-width=".15"/>');
      const nodes=result.nodes.map(p=>'<circle cx="'+p.x+'" cy="'+p.y+'" r=".23" fill="#c65738"/>');
      const wire='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+size+' '+size+'">'+paths.join('')+nodes.join('')+'</svg>';
      proofCtx.drawImage(await render(wire),605,top,180,180);
      proofCtx.fillText(row.name+' · '+result.stats.totalNodes+' nodos',12,top+198);
    }
    let error=0;
    for(let i=0;i<pixels.length;i+=4) for(let channel=0;channel<3;channel++)error+=Math.abs(output[i+channel]-pixels[i+channel]);
    console.log(JSON.stringify({id:row.id,split,size,variant,palette,singleHue,inkRecovered:prepared!==source,mae:error/(width*width*3),nodes:result.stats.totalNodes,edges:edgeMetrics(pixels,output,width,width,160)}));
  }
  if(proof)fs.writeFileSync(path.join(__dirname,(id||split)+'-'+size+'-'+variant+'-palette'+palette+(process.argv.includes('--single-hue')?'-hue':process.argv.includes('--recover-ink')?'-ink':process.argv.includes('--baseline')?'':'-adaptive')+'.png'),proof.toBuffer('image/png'));
}
main().catch(error=>{console.error(error);process.exitCode=1});
