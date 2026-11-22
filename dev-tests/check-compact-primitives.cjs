const assert=require('node:assert/strict'),{Module}=require('node:module'),{buildSync}=require('esbuild');
const {Resvg}=require('@resvg/resvg-js');
const m=new Module(__filename);m._compile(buildSync({stdin:{contents:`
 export {fitCompactOpenBowl,fitCompactDShape} from './src/engine/compactPrimitives';
 export {fitCompactPolygon} from './src/engine/compactMark';
 export {refineCompactPolygons} from './src/engine/compactPolygons';
 export {MarchingWorkspace,traceIsoContours} from './src/engine/classic/tracer';
`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text,__filename+'.bundle.cjs');
const {fitCompactOpenBowl,fitCompactDShape,fitCompactPolygon,refineCompactPolygons,MarchingWorkspace,traceIsoContours}=m.exports;
function contour(content,q,scale=8){
 const transform=['','translate(40 0) rotate(90)','translate(40 40) rotate(180)','translate(0 40) rotate(270)'][q];
 const png=new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" width="${40*scale}" height="${40*scale}"><g transform="${transform}">${content}</g></svg>`).render();
 const pixels=png.pixels,workspace=new MarchingWorkspace(40*scale,40*scale);
 for(let y=0;y<40*scale;y++)for(let x=0;x<40*scale;x++)workspace.set(x,y,pixels[(y*40*scale+x)*4+3]/255);
 return traceIsoContours(workspace,0,0,40*scale-1,40*scale-1,0.5,scale*scale)[0];
}
for(let q=0;q<4;q++){
 const path=cap=>`<path d="M30 8H19A11 11 0 0 0 19 30H30" fill="none" stroke="black" stroke-width="3.2" stroke-linecap="${cap}"/>`;
 const raw=contour(path('butt'),q),snapshot=JSON.stringify(raw),fit=fitCompactOpenBowl(raw,8);
 assert.ok(fit,'missed independent open bowl in orientation '+q);assert.equal(fit.segments.length,10);assert.equal(fit.cornersCount,4);
 assert.equal(JSON.stringify(raw),snapshot);assert.ok(fitCompactOpenBowl([...raw].reverse(),8),'reversed winding changed shape detection');
 if(q===0){const jitter=raw.map(p=>({x:p.x+(p.x/8>29.9 && p.y/8>=8 && p.y/8<=8.35?0.16*8:0),y:p.y}));
  assert.ok(fitCompactOpenBowl(jitter,8),'one noisy terminal sample disabled an otherwise supported flat cap');}
 assert.equal(fitCompactOpenBowl(contour(path('round'),q),8),null,'a round cap was forced flat');
 const d=contour('<path d="M6 9H17A6 6 0 0 1 17 21H6Z"/>',q);
 assert.equal(fitCompactDShape(d,8)?.segments.length,5,'lost a supported D-shaped counter');
 assert.equal(fitCompactDShape(contour('<ellipse cx="20" cy="20" rx="8" ry="6"/>',q),8),null,'an oval became a flat-walled counter');
}
const dense=(vertices,scale=8)=>vertices.flatMap((a,i)=>{const b=vertices[(i+1)%vertices.length],steps=Math.ceil(Math.hypot(a[0]-b[0],a[1]-b[1])*scale);
 return Array.from({length:steps},(_,j)=>({x:(a[0]+(b[0]-a[0])*j/steps)*scale,y:(a[1]+(b[1]-a[1])*j/steps)*scale}));});
assert.equal(fitCompactPolygon(dense([[6,7],[29,12],[17,31]]),8)?.segments.length,3,'an exact triangular face regained redundant nodes');
const svg=(hole)=>`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#f0f0f0"/><path fill="#505050" fill-rule="evenodd" d="M5 5H35V35H5Z M${hole} ${hole}H27V27H${hole}Z"/></svg>`;
const pixels=new Resvg(svg(13)).render().pixels;
const geometry=[[{points:dense([[5.6,4.5],[34.5,5.5],[35.5,34.6],[4.5,35.5]])},{points:dense([[12.4,13.6],[26.5,12.5],[27.5,26.4],[13.5,27.5]])}]];
const updates=refineCompactPolygons(geometry,[[80,80,80]],pixels,40,40,8,[[80,80,80],[125,125,125]]);
assert.equal(updates.length,1,'source-supported polygon repair did not run');
assert.ok(geometry[0].every(loop=>loop.sourcePolygon?.length===4),'rectangle/cutout did not retain exact vertices');
assert.ok(geometry[0][1].sourcePolygon.every(p=>p.x/8>10 && p.y/8>10),'a real cutout gap was welded shut');
const close=[[{points:dense([[5,5],[35,5],[35,35],[5,35]])},{points:dense([[5.8,5.8],[27,5.8],[27,27],[5.8,27]])}]];
refineCompactPolygons(close,[[80,80,80]],new Resvg(svg(5.8)).render().pixels,40,40,8,[[80,80,80]]);
const outer=close[0][0].sourcePolygon??close[0][0].points,inner=close[0][1].sourcePolygon??close[0][1].points;
assert.ok(Math.min(...inner.map(p=>p.x/8))-Math.min(...outer.map(p=>p.x/8))>0.7 &&
 Math.min(...inner.map(p=>p.y/8))-Math.min(...outer.map(p=>p.y/8))>0.7,'a supported narrow separator was erased');
console.log('Independent primitives: rotated/reversed bowls, genuine round caps, D counters vs ovals, exact triangles and source-fitted polygons with preserved gaps.');
