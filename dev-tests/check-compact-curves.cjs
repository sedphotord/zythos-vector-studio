const assert=require('node:assert/strict'),{Module}=require('node:module'),{buildSync}=require('esbuild');
const {Resvg}=require('@resvg/resvg-js');
const moduleUnderTest=new Module(__filename);
moduleUnderTest._compile(buildSync({stdin:{contents:`export {fitCompactCurves} from './src/engine/compactCurves';export {MarchingWorkspace,traceIsoContours} from './src/engine/classic/tracer';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text,__filename+'.bundle.cjs');
const {fitCompactCurves,MarchingWorkspace,traceIsoContours}=moduleUnderTest.exports;
function outline(cap,scale,rotate=false){
 const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${32*scale}" height="${32*scale}"><path transform="${rotate?'translate(32 0) rotate(90)':''}" d="M8 5V18C8 24 20 24 20 18V5" fill="none" stroke="black" stroke-width="3.2" stroke-linecap="${cap}"/></svg>`;
 const rendered=new Resvg(svg).render(),pixels=rendered.pixels,workspace=new MarchingWorkspace(32*scale,32*scale);
 for(let y=0;y<32*scale;y++)for(let x=0;x<32*scale;x++)workspace.set(x,y,pixels[(y*32*scale+x)*4+3]/255);
 return traceIsoContours(workspace,0,0,32*scale-1,32*scale-1,0.5,scale*scale)[0];
}
for(const scale of [4,8,12])for(const rotate of [false,true]){
 const raw=outline('butt',scale,rotate),snapshot=JSON.stringify(raw),fitted=fitCompactCurves(raw,scale);
 assert.ok(fitted,'missed independent flat-capped stroke at '+scale+' / '+rotate);
 assert.equal(JSON.stringify(raw),snapshot,'fitting mutated the input contour');
 assert.ok(fitted.segments.filter(s=>s.type==='L').length>=6,'flat caps or their straight walls were lost');
 assert.equal(fitCompactCurves(outline('round',scale,rotate),scale),null,'a genuine semicircular cap was made square');
}
console.log('Independent vector strokes: flat caps recovered, circular caps rejected, rotation and 4/8/12× sampling preserved.');
