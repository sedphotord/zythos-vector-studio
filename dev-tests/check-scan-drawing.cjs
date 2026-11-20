const assert=require('node:assert/strict');
const {Module}=require('node:module'),{buildSync}=require('esbuild');
const code=buildSync({entryPoints:['src/scanDrawing.ts'],bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text;
const m=new Module(__filename);m._compile(code,__filename+'.bundle.cjs');
const {createScanDrawing}=m.exports;
async function main(){
 let reduced=false;const animations=[];
 function animate(frames,options){
  let complete,reject;const animation={frames,options,progress:0,playState:'running',
   finished:new Promise((resolve,fail)=>{complete=resolve;reject=fail}),
   effect:{getComputedTiming:()=>({progress:animation.progress})},
   done(){if(this.playState==='running'){this.playState='finished';this.progress=1;complete();}},
   cancel(){if(this.playState==='running'){this.playState='idle';reject(new Error('cancel'));}},
  };animations.push(animation);return animation;
 }
 const attributes={d:'M1 2L3 4Z'},path={setAttribute(k,v){attributes[k]=v},animate};
 const drawing=createScanDrawing(()=>reduced);
 drawing.draw(path);drawing.draw(path);
 assert.equal(attributes.d,'M1 2L3 4Z');assert.equal(attributes.pathLength,'1');
 assert.equal(animations[0].frames[0].strokeDashoffset,'1');
 assert.equal(animations[0].frames.at(-1).strokeDashoffset,'0');
 assert.ok(animations[0].options.duration>=800);assert.equal(animations[0].options.easing,'linear');
 assert.ok(animations[1].options.delay>animations[0].options.delay,'layers still appeared in one burst');
 assert.ok(animations[1].options.delay<=350);
 assert.equal(animations[1].options.fill,'backwards','delayed paths flashed complete before drawing');
 let finished=false;const waiting=drawing.finish().then(()=>{finished=true});
 await Promise.resolve();assert.equal(finished,false);animations.forEach(a=>a.done());await waiting;assert.equal(drawing.pending,false);
 drawing.reset();
 const canvas={style:{},animate},cursor={style:{},animate};
 drawing.revealEdges(canvas,50,cursor);const first=animations.at(-2);
 assert.equal(first.frames[0].clipPath,'inset(0 0 100% 0)');assert.equal(first.frames[1].clipPath,'inset(0 0 50% 0)');
 first.progress=0.5;drawing.revealEdges(canvas,100,cursor);
 assert.equal(animations.at(-2).frames[0].clipPath,'inset(0 0 75% 0)','new strips jumped instead of continuing the visible reveal');
 assert.equal(canvas.style.clipPath,'inset(0 0 0% 0)');assert.equal(cursor.style.opacity,'0');
 const resetting=drawing.finish();drawing.reset();await resetting;assert.equal(drawing.pending,false);
 const fade=drawing.fadeOut({animate});assert.equal(animations.at(-1).frames[1].opacity,0);animations.at(-1).done();await fade;
 reduced=true;const count=animations.length;drawing.draw(path);drawing.revealEdges(canvas,100,cursor);await drawing.fadeOut({animate});
 assert.equal(animations.length,count);assert.equal(drawing.pending,false);await drawing.finish();
 reduced=false;drawing.draw({setAttribute(){}});assert.equal(drawing.pending,false);
 drawing.draw(path);const start=Date.now();await drawing.finish();
 assert.ok(Date.now()-start<2200,'a suspended timeline prevented the ready state');drawing.reset();
 console.log('Verified staggered strokes, continuous real-edge reveal, final fade, cancellation, reduced motion, static fallback and bounded waits.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
