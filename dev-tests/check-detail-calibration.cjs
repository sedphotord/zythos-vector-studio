const assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const {Module}=require('node:module'),{buildSync}=require('esbuild');
const {createCanvas,loadImage}=require('@napi-rs/canvas');
const {Resvg}=require('@resvg/resvg-js');
global.OffscreenCanvas=function(w,h){return createCanvas(w,h)};
global.document={createElement:()=>createCanvas(1,1)};
const m=new Module(__filename);
m._compile(buildSync({stdin:{contents:`
 export {vectorizeProfileSourceCanvas as run} from './src/engine/profileEngine';
 export {STUDIO_PRESETS,generateSampleRaster} from './src/engine/presets';
 export {isCompactNeutralMark,cleanCompactMarkLabels,fitCompactPolygon,denoiseCompactMark} from './src/engine/compactMark';
 export {harmonizeCompactRepeats} from './src/engine/compactRepeats';
`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text,__filename+'.bundle.cjs');
const {run,STUDIO_PRESETS,generateSampleRaster,isCompactNeutralMark,cleanCompactMarkLabels,fitCompactPolygon,denoiseCompactMark,harmonizeCompactRepeats}=m.exports;
const settings=id=>({presetId:id,...STUDIO_PRESETS.find(p=>p.id===id).params});
const render=(r,width)=>new Resvg(r.svgString,{fitTo:{mode:'width',value:width}}).render().pixels;
async function main(){
 const baseline=JSON.parse(fs.readFileSync('dev-tests/detail-calibration/unchanged.json'));
 for(const c of baseline.cases){
  const r=run(generateSampleRaster(c.sample),{...settings(c.preset),removeBg:c.removeBg});
  assert.equal(crypto.createHash('sha256').update(r.svgString).digest('hex'),c.sha256,
   c.sample+' / background '+c.removeBg+' changed outside the intended correction');
 }
 console.log('Seven unaffected full-image sample/background results remain byte-identical to '+baseline.sourceCommit.slice(0,7)+'.');
 const bird=generateSampleRaster('hummingbird');
 for(const size of [256,512,768,960]){
  const source=createCanvas(size,size);source.getContext('2d').drawImage(bird,0,0,size,size);
  const r=run(source,{...settings('illustration'),removeBg:true}),pixels=render(r,512);
  const rgba=(x,y)=>[...pixels.slice((y*512+x)*4,(y*512+x)*4+4)];
  assert.equal(rgba(0,0)[3],0,'exterior was retained');
  for(const [x,y]of [[375,144],[322,155]]){
   const p=rgba(x,y);assert.ok(Math.max(...p.slice(0,3))<70 && p[3]===255,'lost beak/pupil at '+size);
  }
  const eye=rgba(312,155);assert.ok(Math.min(...eye.slice(0,3))>240 && eye[3]===255,'lost enclosed white at '+size);
 }
 console.log('Classic illustration keeps beak, pupil and opaque white eye ring at 256, 512, 768 and 960 px.');
 const image=await loadImage('dev-tests/detail-calibration/cursor-source.jpg');
 const source=createCanvas(image.width,image.height);source.getContext('2d').drawImage(image,0,0);
 assert.equal(isCompactNeutralMark(source),true);
 const snapshot=new Uint8ClampedArray(source.getContext('2d').getImageData(0,0,image.width,image.height).data);
 const params=settings('logo'),r=run(source,params,101),pixels=render(r,image.width);
 assert.ok(r.stats.totalNodes<=230,'compact lettering regained noisy nodes');
 assert.ok(r.stats.totalPaths<=14,'compression chips regained separate paths');
 assert.equal(r.layers.length,3,'lost the supported light-gray face');
 for(const[x,y]of [[30,96],[48,95]]){
  const p=(y*image.width+x)*4;assert.ok(pixels[p]>100 && pixels[p]<130 && pixels[p+3]===255,'lost a gray face');
 }
 assert.equal(pixels[(94*image.width+40)*4+3],0,'a gray overlay invaded the central cutout');
 const opaque=run(source,{...params,removeBg:false},101),opaquePixels=render(opaque,image.width);
 assert.equal(opaque.layers.length,4,'opaque artwork lost its recovered palette');
 assert.ok(opaque.stats.totalNodes<200,'keeping the background disabled detail cleanup');
 assert.equal(opaque.stats.ellipsesCount,2,'the supported inner and outer oval of O lost their primitive fit');
 const ink=opaque.layers.find(layer=>Math.max(...layer.rgb)<60);
 let previous=null,flatTopCaps=0;
 for(const command of ink.commands){
  if(command.type==='L' && previous && Math.abs(command.y-previous.y)<1e-5 &&
   command.y>78 && command.y<81 && Math.min(command.x,previous.x)>76 && Math.max(command.x,previous.x)<94 &&
   Math.abs(command.x-previous.x)>2 && Math.abs(command.x-previous.x)<4)flatTopCaps++;
  previous=command.type==='Z'?null:command;
 }
 assert.equal(flatTopCaps,2,'U regained tilted or rounded flat terminals');
 const paths=commands=>{const out=[];let path=[];for(const c of commands){if(c.type==='M'){path=[c];out.push(path)}else if(c.type!=='Z')path.push(c);}return out;};
 const lettering=paths(ink.commands);
 assert.equal(lettering[0].filter(c=>c.type==='C').length,4,'C lost its paired smooth bowl');
 assert.equal(lettering[0].filter(c=>c.type==='L').length,6,'C regained irregular terminals');
 const transparentInk=r.layers.find(layer=>Math.max(...layer.rgb)<60);
 assert.equal(paths(transparentInk.commands)[0].filter(c=>c.type==='C').length,4,'removing the panel disabled the supported C bowl');
 const frame=opaque.layers.find(layer=>layer.rgb.every(v=>v>60 && v<100)),face=opaque.layers.find(layer=>layer.rgb.every(v=>v>100 && v<140));
 const polygons=paths(frame.commands);
 assert.equal(polygons[0].filter(c=>c.type==='L').length,6,'the emblem exterior regained redundant corners');
 assert.equal(polygons[1].filter(c=>c.type==='L').length,4,'the arrow cutout regained bent sides');
 assert.equal(face.commands.filter(c=>c.type==='L').length,3,'the triangular face regained extra nodes');
 const tip=polygon=>polygon.reduce((best,p)=>p.y>best.y?p:best,polygon[0]);
 const tip0=tip(polygons[0]),tip1=tip(polygons[1]),tip2=tip(paths(face.commands)[0]);
 assert.ok(Math.hypot(tip0.x-tip1.x,tip0.y-tip1.y)<1e-6 && Math.hypot(tip0.x-tip2.x,tip0.y-tip2.y)<1e-6,'neighboring faces no longer share the same tip');
 const junction=polygons[1].find(p=>p.y>85 && p.y<90);
 assert.ok(junction && Math.abs(junction.x-tip0.x)<1e-6,'the central shared edge is no longer vertical');
 for(const[x,y]of [[102,84],[139,87],[157,84]]){
  const p=(y*image.width+x)*4;assert.ok(opaquePixels[p]>=230 && opaquePixels[p+3]===255,'opaque counter changed');
 }
 for(const[x,y]of [[102,84],[139,87],[157,84]])assert.equal(pixels[(y*image.width+x)*4+3],0,'closed a letter counter');
 const detail=run(source,{...params,pathPrecision:10},101);
 const roundtrip=run(source,params,101);
 assert.equal(roundtrip.svgString,r.svgString,'precision switch reused the wrong quantized calibration');
 assert.notEqual(detail.svgString,r.svgString,'detail precision was ignored');
 assert.deepEqual(source.getContext('2d').getImageData(0,0,image.width,image.height).data,snapshot,'changed source pixels');
 assert.equal(isCompactNeutralMark(bird),false,'illustrations entered neutral cleanup');
 const colored=createCanvas(image.width,image.height);colored.getContext('2d').drawImage(source,0,0);
 colored.getContext('2d').fillStyle='#f00';colored.getContext('2d').fillRect(80,80,4,4);
 assert.equal(isCompactNeutralMark(colored),false,'colored detail entered neutral cleanup');
 const transparent=createCanvas(image.width,image.height);transparent.getContext('2d').drawImage(source,0,0);
 transparent.getContext('2d').clearRect(0,0,1,1);assert.equal(isCompactNeutralMark(transparent),false);
 // Minority JPEG chips are removed; separate dots, meaningful counters and genuinely mixed fills survive.
 const w=40,h=20,labels=new Int32Array(w*h).fill(-1);
 const rect=(x,y,width,height,ink)=>{for(let yy=y;yy<y+height;yy++)for(let xx=x;xx<x+width;xx++)labels[yy*w+xx]=ink;};
 rect(2,2,12,14,0);labels[4*w+4]=1;labels[8*w+8]=-1;rect(7,10,3,3,-1);
 rect(17,3,2,2,1);rect(23,2,6,14,0);rect(29,2,6,14,1);
 cleanCompactMarkLabels(labels,w,h,2,1);
 assert.equal(labels[4*w+4],0);assert.equal(labels[8*w+8],0);assert.equal(labels[11*w+8],-1);
 assert.equal(labels[3*w+17],1);assert.equal(labels[5*w+25],0);assert.equal(labels[5*w+31],1);
 const hex=Array.from({length:6},(_,i)=>({x:20+18*Math.cos(i*Math.PI/3),y:22+18*Math.sin(i*Math.PI/3)}));
 const polygon=hex.flatMap((a,i)=>Array.from({length:48},(_,j)=>{const b=hex[(i+1)%6],t=j/48;
  return {x:(a.x+(b.x-a.x)*t+Math.sin(j)*0.08)*6,y:(a.y+(b.y-a.y)*t+Math.cos(j)*0.08)*6};}));
 assert.equal(fitCompactPolygon(polygon,6)?.segments.length,6,'missed supported straight sides');
 const circle=Array.from({length:240},(_,i)=>({x:(20+10*Math.cos(i*Math.PI/120))*6,y:(20+10*Math.sin(i*Math.PI/120))*6}));
 assert.equal(fitCompactPolygon(circle,6),null,'polygon fitting flattened a genuine curve');
 // An independent JPEG composition exercises the gate without a brand-specific template.
 const mark=createCanvas(240,180),ctx=mark.getContext('2d');ctx.fillStyle='#efeeea';ctx.fillRect(0,0,240,180);
 ctx.fillStyle='#545454';ctx.beginPath();hex.forEach((p,i)=>{const x=p.x+15,y=p.y+68;i?ctx.lineTo(x,y):ctx.moveTo(x,y)});ctx.closePath();ctx.fill();
 ctx.fillStyle='#111111';ctx.beginPath();ctx.arc(90,90,16,0,Math.PI*2);ctx.fill();
 ctx.fillStyle='#efeeea';ctx.beginPath();ctx.arc(90,90,9,0,Math.PI*2);ctx.fill();
 ctx.fillStyle='#111111';ctx.fillRect(130,74,9,32);ctx.beginPath();ctx.moveTo(156,74);ctx.lineTo(184,90);ctx.lineTo(156,106);ctx.closePath();ctx.fill();
 ctx.beginPath();ctx.arc(210,90,1.8,0,Math.PI*2);ctx.fill();
 assert.equal(denoiseCompactMark(mark),mark,'already-flat input was unnecessarily filtered');
 for(const quality of [70,90]){
  const im=await loadImage(mark.toBuffer('image/jpeg',quality)),jpeg=createCanvas(240,180);jpeg.getContext('2d').drawImage(im,0,0);
  assert.equal(isCompactNeutralMark(jpeg),true,'missed independent neutral JPEG');
  const rgba=render(run(jpeg,params),240);
  assert.equal(rgba[(90*240+90)*4+3],0,'neutral JPEG closed its real counter');
  for(const[x,y]of [[90,76],[134,90],[165,90],[210,90]])assert.ok(rgba[(y*240+x)*4+3]>220,'neutral JPEG erased its ring, stroke or dot');
 }
 const dense=vertices=>vertices.flatMap((a,i)=>{const b=vertices[(i+1)%vertices.length];return Array.from({length:24},(_,j)=>({x:(a[0]+(b[0]-a[0])*j/24)*6,y:(a[1]+(b[1]-a[1])*j/24)*6}));});
 const letter=dense([[0,0],[9,0],[12,3],[12,7],[9,10],[13,20],[9,20],[5,11],[3,11],[3,20],[0,20]]);
 const counter=dense([[3,3],[3,7],[8,7],[9,6],[9,4],[8,3]]);
 const a={points:letter,isHole:false},ah={points:counter,isHole:true};
 const b={points:letter.map((p,i)=>({x:p.x+180+Math.sin(i)*0.5,y:p.y+Math.cos(i)*0.5})),isHole:false};
 const bh={points:counter.map((p,i)=>({x:p.x+180+Math.sin(i)*0.4,y:p.y+Math.cos(i)*0.4})),isHole:false};
 const unrelated={points:circle.map(p=>({x:p.x+300,y:p.y})),isHole:false};
 const untouched=JSON.stringify(unrelated);
 assert.equal(harmonizeCompactRepeats([[a,ah,b,bh,unrelated]],[[25,25,25]],6),1,'repeated glyph consensus was not applied');
 assert.equal(a.points.length,b.points.length);assert.equal(ah.points.length,bh.points.length);
 assert.equal(bh.isHole,true,'ambiguous marching winding misclassified a counter');
 const dx=b.points[0].x-a.points[0].x,dy=b.points[0].y-a.points[0].y;
 a.points.forEach((p,i)=>{assert.ok(Math.abs(b.points[i].x-p.x-dx)<1e-6);assert.ok(Math.abs(b.points[i].y-p.y-dy)<1e-6);});
 assert.equal(JSON.stringify(unrelated),untouched,'different contours were incorrectly made identical');
 console.log(`Cursor: ${r.stats.totalNodes} nodes / ${r.stats.totalPaths} paths (previous: 383 / 25); counters, settings invalidation, dots and mixed fills preserved.`);
}
main().catch(e=>{console.error(e);process.exitCode=1});
