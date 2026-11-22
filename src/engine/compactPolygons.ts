import {fitCompactPolygon} from './compactMark';
type Point={x:number;y:number};
type Loop={points:Point[];sourcePolygon?:Point[]};
export interface PolygonRefinement {before:Point[][];after:Point[][]}
const area=(p:Point[])=>p.reduce((s,a,i)=>{const b=p[(i+1)%p.length];return s+a.x*b.y-a.y*b.x},0)/2;
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
function inside(p:Point,polygon:Point[]):boolean{
 let hit=false;for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
  const a=polygon[i],b=polygon[j];if((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)hit=!hit;
 }return hit;
}
function edgeDistance(p:Point,a:Point,b:Point):number{
 const dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));
 return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
}
function simple(p:Point[]):boolean{
 if(p.some((a,i)=>distance(a,p[(i+1)%p.length])<0.6))return false;
 const side=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
 for(let i=0;i<p.length;i++)for(let j=i+2;j<p.length;j++){
  if(i===0 && j===p.length-1)continue;const a=p[i],b=p[(i+1)%p.length],c=p[j],d=p[(j+1)%p.length];
  if(side(a,b,c)*side(a,b,d)<-1e-8 && side(c,d,a)*side(c,d,b)<-1e-8)return false;
 }return true;
}

/** Fit small polygonal emblems and their cut-outs against the original JPEG,
 * using the recovered tones only as colour hypotheses. No brand geometry is stored.
 */
export function refineCompactPolygons(geometry:Loop[][],palette:number[][],pixels:Uint8ClampedArray,
 width:number,height:number,scale:number,tones:number[][]):PolygonRefinement[]{
 const bg=(pixels[0]+pixels[1]+pixels[2])/3;
 const inks=tones.filter(rgb=>Math.min(...rgb)>45 && Math.max(...rgb)<180 && Math.max(...rgb)-Math.min(...rgb)<12)
  .map(rgb=>(rgb[0]+rgb[1]+rgb[2])/3);
 if(!inks.length)return [];const refinements:PolygonRefinement[]=[];
 for(let color=0;color<geometry.length;color++){
  const rgb=palette[color];if(!rgb || Math.min(...rgb)<45 || Math.max(...rgb)>180 || Math.max(...rgb)-Math.min(...rgb)>12)continue;
  const available=geometry[color].flatMap(loop=>{
   const fitted=fitCompactPolygon(loop.points,scale);if(!fitted)return [];
   return [{loop,polygon:fitted.segments.map(p=>({x:p.x/scale,y:p.y/scale}))}];
  });
  for(const outer of available){
   const children=available.filter(other=>other!==outer && Math.abs(area(other.polygon))<Math.abs(area(outer.polygon)) && other.polygon.every(p=>inside(p,outer.polygon)));
   if(children.length!==1 || outer.polygon.length>8 || children[0].polygon.length>8)continue;
   const group=[outer,children[0]],original=group.map(item=>item.polygon.map(p=>({...p})));
   const xs=original[0].map(p=>p.x),ys=original[0].map(p=>p.y),left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
   if(right-left<8 || bottom-top<8 || right-left>40 || bottom-top>40 || Math.abs(area(original[0]))<60)continue;
   const x0=Math.max(0,Math.floor(left)-2),x1=Math.min(width,Math.ceil(right)+2),y0=Math.max(0,Math.floor(top)-2),y1=Math.min(height,Math.ceil(bottom)+2);
   const samples:Point[]=[],observed:number[]=[];
   for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
    const offset=(y*width+x)*4;observed.push((pixels[offset]+pixels[offset+1]+pixels[offset+2])/3);
    for(let j=0;j<4;j++)for(let i=0;i<4;i++)samples.push({x:x+(i+0.5)/4,y:y+(j+0.5)/4});
   }
   const mask=(polygon:Point[])=>Uint8Array.from(samples,p=>Number(inside(p,polygon)));
   const polygons=original.map(p=>p.map(v=>({...v}))),masks=polygons.map(mask);
   const score=(candidateMasks:Uint8Array[])=>{
    let error=0;for(let i=0;i<observed.length;i++){
     let count=0;for(let j=0;j<16;j++)count+=candidateMasks[0][i*16+j]^candidateMasks[1][i*16+j];
     const coverage=count/16;let best=Infinity;
     for(const ink of inks){const d=observed[i]-(bg+(ink-bg)*coverage);best=Math.min(best,d*d);}error+=best;
    }return error;
   };
   const baseline=score(masks);let error=baseline;
   if(baseline<2000)continue;
   for(const step of [0.5,0.25,0.125])for(let pass=0;pass<3;pass++){
    let changed=false;
    for(let k=0;k<polygons.length;k++)for(let i=0;i<polygons[k].length;i++)for(const axis of ['x','y'] as const)for(const direction of [-1,1]){
     const polygon=polygons[k].map(p=>({...p}));polygon[i][axis]+=step*direction;
     if(distance(polygon[i],original[k][i])>2 || !simple(polygon))continue;
     const candidate=mask(polygon),candidateMasks=[...masks];candidateMasks[k]=candidate;
     const value=score(candidateMasks);
     if(value<error-1){polygons[k]=polygon;masks[k]=candidate;error=value;changed=true;}
    }if(!changed)break;
   }
   // Removing a redundant vertex is allowed only when the pixel fit is retained.
   for(let k=0;k<polygons.length;k++)for(let i=polygons[k].length-1;i>=0 && polygons[k].length>3;i--){
    const polygon=polygons[k],a=polygon[(i+polygon.length-1)%polygon.length],b=polygon[(i+1)%polygon.length];
    if(edgeDistance(polygon[i],a,b)>0.8)continue;
    const p=polygon[i],ux=p.x-a.x,uy=p.y-a.y,vx=b.x-p.x,vy=b.y-p.y;
    if((ux*vx+uy*vy)/(Math.hypot(ux,uy)*Math.hypot(vx,vy))<Math.cos(Math.PI/18))continue;
    const candidate=polygon.filter((_,j)=>j!==i);if(!simple(candidate))continue;
    const nextMasks=[...masks],next=mask(candidate);nextMasks[k]=next;const value=score(nextMasks);
    if(value<=Math.min(error+baseline*0.03,baseline*0.8)){polygons[k]=candidate;masks[k]=next;error=value;}
   }
   // Prefer one shared corner only inside a sub-pixel uncertainty budget. A
   // visible separator in the source makes the welded candidate fail the score.
   for(let i=0;i<polygons[0].length;i++)for(let j=0;j<polygons[1].length;j++){
    const a=polygons[0][i],b=polygons[1][j];if(distance(a,b)>1.25)continue;
    const next=polygons.map(polygon=>polygon.map(p=>({...p})));
    next[1][j]={...a};if(next.some(polygon=>!simple(polygon)))continue;
    if(Math.abs(Math.abs(area(next[1]))/Math.abs(area(original[1]))-1)>0.1)continue;
    const nextMasks=next.map(mask),value=score(nextMasks);
    if(value<=Math.min(error+baseline*0.03,baseline*0.8)){polygons[0]=next[0];polygons[1]=next[1];masks[0]=nextMasks[0];masks[1]=nextMasks[1];error=value;}
   }
   // Align supported H/V runs together, including vertices shared by two faces.
   const vertices:Point[]=[],indices=polygons.map(polygon=>polygon.map(p=>{
    const found=vertices.findIndex(q=>distance(p,q)<1e-6);if(found>=0)return found;vertices.push({...p});return vertices.length-1;
   }));
   const parents=[vertices.map((_,i)=>i),vertices.map((_,i)=>i)];
   const root=(axis:number,i:number):number=>parents[axis][i]===i?i:(parents[axis][i]=root(axis,parents[axis][i]));
   indices.forEach(frame=>frame.forEach((id,i)=>{
    const next=frame[(i+1)%frame.length],a=vertices[id],b=vertices[next],dx=Math.abs(b.x-a.x),dy=Math.abs(b.y-a.y);
    if(Math.hypot(dx,dy)<6)return;
    const axis=dx<=0.75 && dx<=dy*0.05?0:dy<=0.75 && dy<=dx*0.05?1:-1;
    if(axis>=0)parents[axis][root(axis,id)]=root(axis,next);
   }));
   const aligned=vertices.map(p=>({...p}));
   for(let axis=0;axis<2;axis++){
    const sums=new Map<number,{sum:number;count:number}>(),key=axis===0?'x':'y';
    vertices.forEach((p,i)=>{const r=root(axis,i),entry=sums.get(r)??{sum:0,count:0};entry.sum+=p[key];entry.count++;sums.set(r,entry);});
    aligned.forEach((p,i)=>{const entry=sums.get(root(axis,i))!;p[key]=entry.sum/entry.count;});
   }
   const projected=indices.map(frame=>frame.map(i=>aligned[i]));
   if(projected.every(simple)){
    const nextMasks=projected.map(mask),value=score(nextMasks);
    if(value<=baseline*0.8){polygons[0]=projected[0];polygons[1]=projected[1];error=value;}
   }
   const contained=polygons[1].every(p=>inside(p,polygons[0]) || polygons[0].some((a,i)=>edgeDistance(p,a,polygons[0][(i+1)%polygons[0].length])<0.2));
   if(error>baseline*0.8 || !contained || polygons.some((p,i)=>area(p)*area(original[i])<=0 || Math.abs(Math.abs(area(p))/Math.abs(area(original[i]))-1)>0.1))continue;
   group.forEach((item,k)=>{item.loop.sourcePolygon=polygons[k].map(p=>({x:p.x*scale,y:p.y*scale}));item.loop.points=polygons[k].flatMap((a,i)=>{
    const b=polygons[k][(i+1)%polygons[k].length],steps=Math.ceil(distance(a,b)*scale);
    return Array.from({length:steps},(_,j)=>({x:(a.x+(b.x-a.x)*j/steps)*scale,y:(a.y+(b.y-a.y)*j/steps)*scale}));
   });});refinements.push({before:original,after:polygons});
  }
 }
 return refinements;
}
