const fs=require('node:fs'),path=require('node:path'),{Module}=require('node:module');
const {createCanvas,loadImage,Path2D}=require('@napi-rs/canvas');
const {Resvg}=require('@resvg/resvg-js'),{edgeMetrics}=require('../edge-metrics.cjs');
const {buildSync}=require('esbuild');
global.OffscreenCanvas=function(w,h){return createCanvas(w,h)};
global.Path2D=Path2D;
const bundled=buildSync({stdin:{contents:`
 export {vectorizeProfileSourceCanvas as run} from './src/engine/profileEngine';
 export {vectorizeSourceCanvas as classic} from './src/engine/classic/vectorizer';
 export {reducedPaletteCandidates} from './src/engine/autoInk';
 export {STUDIO_PRESETS} from './src/engine/presets';
`,resolveDir:path.resolve(__dirname,'../..')},bundle:true,write:false,platform:'node',format:'cjs'});
const mod=new Module(__filename);
mod._compile(bundled.outputFiles[0].text,__filename+'.bundle.cjs');
const {run,classic,reducedPaletteCandidates,STUDIO_PRESETS}=mod.exports;
const bank=require('./manifest.json');
async function main(){
 const split=process.argv[2],rows=bank.logos.filter(r=>r.split===split);
 if(!rows.length)throw Error('Unknown partition');
 const summary={split,designs:rows.length,screened:0,eligible:0,changed:[],conditions:{},candidateCounts:{}};
 for(const [index,row] of rows.entries()){
  const size=[48,80,160][index%3],variant=['jpeg55','white','jpeg55','margin','transparent'][index%5];
  const filename=size+'-'+variant+(variant==='jpeg55'?'.jpg':'.png');
  const image=await loadImage(path.join(__dirname,'inputs',split,row.id,filename));
  const source=createCanvas(size,size);source.getContext('2d').drawImage(image,0,0);
  summary.screened++;
  summary.conditions[filename]=(summary.conditions[filename]||0)+1;
  const candidates=reducedPaletteCandidates(source);
  if(!candidates.length)continue;
  summary.eligible++;
  for(const count of candidates)summary.candidateCounts[count]=(summary.candidateCounts[count]||0)+1;
  const params={presetId:'logo',...STUDIO_PRESETS[0].params,removeBg:index%2===0};
  const before=classic(source,params),after=run(source,params);
  if(before.svgString===after.svgString)continue;
  const ref=await loadImage(new Resvg(fs.readFileSync(path.join(__dirname,row.ref)),{font:{loadSystemFonts:false},fitTo:{mode:'width',value:640}}).render().asPng());
  const target=createCanvas(256,256),ctx=target.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,256,256);
  const scale=256*(1-2*bank.variants.find(v=>v.id===variant).margin)/Math.max(ref.width,ref.height);
  ctx.drawImage(ref,(256-ref.width*scale)/2,(256-ref.height*scale)/2,ref.width*scale,ref.height*scale);
  const pixels=ctx.getImageData(0,0,256,256).data;
  function metrics(result){
   const rendered=new Resvg(result.svgString,{background:'white',font:{loadSystemFonts:false},fitTo:{mode:'width',value:256}}).render().pixels;
   let sum=0;for(let i=0;i<pixels.length;i+=4)for(let k=0;k<3;k++)sum+=Math.abs(pixels[i+k]-rendered[i+k]);
   return {mae:sum/(256*256*3),nodes:result.stats.totalNodes,f:edgeMetrics(pixels,rendered,256,256,160).fScore};
  }
  summary.changed.push({id:row.id,size,variant,removeBg:params.removeBg,before:metrics(before),after:metrics(after)});
 }
 fs.writeFileSync(path.join(__dirname,'adaptive-'+split+'.json'),JSON.stringify(summary,null,2)+'\n');
 console.log(split, summary.screened,summary.eligible,summary.changed.length);
}
main().catch(e=>{console.error(e);process.exitCode=1});
