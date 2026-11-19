const assert=require('node:assert/strict');
const {Module}=require('node:module'),{buildSync}=require('esbuild');
const code=buildSync({entryPoints:['src/scanDrawing.ts'],bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text;
const m=new Module(__filename);m._compile(code,__filename+'.bundle.cjs');
const {createScanDrawing}=m.exports;
async function main(){
 let reduced=false,complete,reject,frames,options,cancelled=0;
 const attributes={d:'M1 2L3 4Z'},path={setAttribute(k,v){attributes[k]=v},animate(f,o){
  frames=f;options=o;return {finished:new Promise((resolve,fail)=>{complete=resolve;reject=fail}),cancel(){cancelled++;reject(new Error('cancel'));}};
 }};
 const drawing=createScanDrawing(()=>reduced);drawing.draw(path);
 assert.equal(attributes.d,'M1 2L3 4Z');assert.equal(attributes.pathLength,'1');
 assert.equal(frames[0].strokeDashoffset,'1');assert.equal(frames[1].strokeDashoffset,'0');
 assert.ok(options.duration<=750);assert.equal(drawing.pending,true);
 let finished=false;const waiting=drawing.finish().then(()=>{finished=true});
 await Promise.resolve();assert.equal(finished,false);complete();await waiting;assert.equal(drawing.pending,false);
 drawing.draw(path);const resetting=drawing.finish();drawing.reset();await resetting;
 assert.equal(cancelled,1);assert.equal(drawing.pending,false);
 reduced=true;drawing.draw(path);assert.equal(drawing.pending,false);await drawing.finish();
 reduced=false;drawing.draw({setAttribute(){}});assert.equal(drawing.pending,false);
 drawing.draw(path);const start=Date.now();await drawing.finish();
 assert.ok(Date.now()-start<1100,'a suspended timeline prevented the ready state');drawing.reset();
 console.log('Verified real-path stroke reveal, completion, cancellation, reduced motion, static fallback and bounded wait.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
