const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Module}=require('node:module'),{buildSync}=require('esbuild');
const {createCanvas,loadImage}=require('@napi-rs/canvas');
global.OffscreenCanvas=function(w,h){return createCanvas(w,h)};
global.document={createElement:()=>createCanvas(1,1)};

// Preserve the source hashes and explicitly pin the user-authorized calibration
// separately. Other historical modules and shared weights must stay identical.
const provenance=require('../src/engine/classic/provenance.json');
for(const[name,expected]of Object.entries(provenance.sharedFiles)){
 const source=fs.readFileSync(path.join('src/engine',name),'utf8').replace(/\r\n/g,'\n');
 assert.equal(crypto.createHash('sha256').update(source).digest('hex'),expected,'A shared helper changed the preserved classic engine: '+name);
}
for(const[name,expected]of Object.entries(provenance.files)){
 let source=fs.readFileSync(path.join('src/engine/classic',name),'utf8').replace(/\r\n/g,'\n');
 source=source.replace(/from '\.\.\/(canvas|shapeFit|presets|coverageWeights\.json)'/g,"from './$1'")
  .replace("import type { ProcessingProgress } from '../cachedVectorizer';\n",'')
  .replace('  aiUpscaledCanvas: AnyCanvas | null = null,\n  onProgress?: (event: ProcessingProgress) => void','  aiUpscaledCanvas: AnyCanvas | null = null')
  .replace('\n/** Release large working buffers when another engine is selected. */\nexport function releaseQuantizedStage(): void {\n  cachedQuantizedStage = null;\n}\n','')
  .replace("    onProgress?.({phase:'fitting',vectorPreview:{width:origW,height:origH,path:pathData}});\n",'')
  .replace(/^[ \t]*onProgress\?\.\(\{phase:'(?:palette|background|contours|fitting)'\}\);\n/gm,'');
 assert.equal(crypto.createHash('sha256').update(source).digest('hex'),provenance.calibrations?.[name]?.sha256 ?? expected,
  'Classic engine changed outside its documented calibration/adapters: '+name);
}
const code=buildSync({stdin:{contents:`
 export {vectorizeProfileSourceCanvas as route} from './src/engine/profileEngine';
 export {vectorizeSourceCanvas as classic} from './src/engine/classic/vectorizer';
 export {vectorizeSourceCanvas as recent} from './src/engine/vectorizer';
 export {createCachedVectorizer} from './src/engine/cachedVectorizer';
 export {STUDIO_PRESETS,generateSampleRaster} from './src/engine/presets';
`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text;
const m=new Module(__filename);m._compile(code,__filename+'.bundle.cjs');
const {route,classic,recent,createCachedVectorizer,STUDIO_PRESETS,generateSampleRaster}=m.exports;
async function main(){
 const image=await loadImage('dev-tests/edge-training/brands/adidas_48.png'),source=createCanvas(image.width,image.height);
 source.getContext('2d').drawImage(image,0,0);
 const standard=STUDIO_PRESETS.filter(p=>p.id!=='recent');assert.equal(standard.length,5);
 let differences=0;
 for(const preset of standard){
  const params={presetId:preset.id,...preset.params},actual=route(source,params);
  assert.equal(actual.stats.engineVersion,'classic');
  assert.equal(actual.svgString,classic(source,params).svgString,preset.id+' did not restore the prior engine');
  if(actual.svgString!==recent(source,params).svgString)differences++;
 }
 assert.ok(differences>0,'fixture did not distinguish the two engines');
 const recentPreset=STUDIO_PRESETS.find(p=>p.id==='recent');
 assert.deepEqual(recentPreset.params,STUDIO_PRESETS.find(p=>p.id==='illustration').params);
 const bird=generateSampleRaster('hummingbird'),settings={presetId:'recent',...recentPreset.params,removeBg:true};
 const previews=[];
 const actual=route(bird,settings,0,null,event=>{if(event.vectorPreview)previews.push(event.vectorPreview.path)}),expected=recent(bird,{...settings,presetId:'illustration'});
 assert.deepEqual(previews,actual.wireframePaths,'live trace preview did not match the actual fitted result');
 assert.equal(actual.stats.engineVersion,'recent');
 assert.equal(actual.svgString,expected.svgString,'recent profile did not preserve the current illustration engine');
 // The bird's targeted background correction now legitimately agrees. Neutral
 // counters retain their historical difference and still prove engine isolation.
 const ring=createCanvas(64,64),ctx=ring.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,64,64);
 ctx.fillStyle='#151515';ctx.beginPath();ctx.arc(32,32,24,0,Math.PI*2);ctx.fill();
 ctx.fillStyle='white';ctx.beginPath();ctx.arc(32,32,12,0,Math.PI*2);ctx.fill();
 assert.notEqual(route(ring,settings).svgString,classic(ring,{...settings,presetId:'illustration'}).svgString,
  'neutral counter fixture did not distinguish the two engines');
 const pipeline=createCachedVectorizer(),oldParams={presetId:'logo',...standard[0].params},newParams={presetId:'recent',...recentPreset.params};
 const old=await pipeline(source,oldParams,1),next=await pipeline(source,newParams,1);
 assert.equal(old.stats.engineVersion,'classic');assert.equal(next.stats.engineVersion,'recent');
 const cachedOld=await pipeline(source,oldParams,1),cachedNew=await pipeline(source,newParams,1);
 assert.equal(cachedOld.stats.cacheHit,true);assert.equal(cachedNew.stats.cacheHit,true);
 assert.equal(cachedOld.svgString,old.svgString);assert.equal(cachedNew.svgString,next.svgString);
 assert.notEqual(cachedNew.stats.engineVersion,cachedOld.stats.engineVersion,'profile switch reused the other engine result');
 const without=await pipeline(source,{...newParams,removeBg:true},1),withAgain=await pipeline(source,newParams,1);
 assert.equal(without.stats.engineVersion,'recent');assert.equal(withAgain.stats.cacheHit,true);
 console.log('Verified classic provenance and pinned calibration, all five profiles, recent profile parity and isolated profile/background caches.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
