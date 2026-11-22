import type {FittedLoop,FittedSegment,TracePoint} from './classic/tracer';

type Point=TracePoint;
type Bowl=[number,number,number,number,number,number]; // left, right, top, bottom, ellipse centre x, thickness
const K=0.5522847498307936;
const rotate=(p:Point,q:number):Point=>q===0?{...p}:q===1?{x:-p.y,y:p.x}:q===2?{x:-p.x,y:-p.y}:{x:p.y,y:-p.x};
const area=(p:Point[])=>p.reduce((sum,a,i)=>{const b=p[(i+1)%p.length];return sum+a.x*b.y-a.y*b.x},0)/2;
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
export function exactCompactPolygon(vertices:Point[]):FittedLoop{
 return {startX:vertices[0].x,startY:vertices[0].y,segments:vertices.map((_,i)=>({type:'L',...vertices[(i+1)%vertices.length],
  x1:0,y1:0,x2:0,y2:0,startsAtCorner:true})),linesCount:vertices.length,curvesCount:0,cornersCount:vertices.length};
}
function valid(p:Bowl):boolean{
 const [l,r,t,b,cx,width]=p,rx=cx-l,ry=(b-t)/2;
 return width>=1.2 && width<=5 && rx>width+1 && ry>width+1 && r>cx+0.6 &&
  rx>ry*0.65 && rx<ry*1.4 && r-l<42 && b-t<42;
}
function segmentDistance(p:Point,x0:number,y0:number,x1:number,y1:number):number{
 const dx=x1-x0,dy=y1-y0,u=Math.max(0,Math.min(1,((p.x-x0)*dx+(p.y-y0)*dy)/(dx*dx+dy*dy||1)));
 return Math.hypot(p.x-x0-u*dx,p.y-y0-u*dy);
}
function boundaryDistance(p:Point,model:Bowl):number{
 const [l,r,t,b,cx,width]=model,cy=(t+b)/2,rx=cx-l,ry=(b-t)/2;
 let result=Math.min(segmentDistance(p,cx,t,r,t),segmentDistance(p,cx,b,r,b),
  segmentDistance(p,cx,t+width,r,t+width),segmentDistance(p,cx,b-width,r,b-width),
  segmentDistance(p,r,t,r,t+width),segmentDistance(p,r,b-width,r,b));
 if(p.x<=cx){
  for(const inset of [0,width]){
   const dx=p.x-cx,dy=p.y-cy,q=Math.hypot(dx/(rx-inset),dy/(ry-inset));
   if(q>1e-9)result=Math.min(result,Math.abs(1-1/q)*Math.hypot(dx,dy));
  }
 }
 return result;
}
function commands(p:Bowl):FittedLoop{
 const [l,r,t,b,cx,width]=p,cy=(t+b)/2,rx=cx-l,ry=(b-t)/2;
 const segments:FittedSegment[]=[];
 const line=(x:number,y:number,corner=false)=>segments.push({type:'L',x,y,x1:0,y1:0,x2:0,y2:0,startsAtCorner:corner});
 const curve=(x1:number,y1:number,x2:number,y2:number,x:number,y:number)=>segments.push({type:'C',x1,y1,x2,y2,x,y,startsAtCorner:false});
 line(cx,t,true);curve(cx-K*rx,t,l,cy-K*ry,l,cy);curve(l,cy+K*ry,cx-K*rx,b,cx,b);
 line(r,b);line(r,b-width,true);line(cx,b-width,true);
 curve(cx-K*(rx-width),b-width,l+width,cy+K*(ry-width),l+width,cy);
 curve(l+width,cy-K*(ry-width),cx-K*(rx-width),t+width,cx,t+width);
 line(r,t+width);line(r,t,true);
 return {startX:r,startY:t,segments,linesCount:6,curvesCount:4,cornersCount:4};
}
function sample(loop:FittedLoop):Point[]{
 const out:Point[]=[{x:loop.startX,y:loop.startY}];let a=out[0];
 for(const s of loop.segments){
  const length=s.type==='L'?distance(a,s):distance(a,{x:s.x1,y:s.y1})+Math.hypot(s.x2-s.x1,s.y2-s.y1)+distance({x:s.x2,y:s.y2},s);
  const steps=Math.max(2,Math.ceil(length/0.15));
  for(let i=1;i<=steps;i++){
   const t=i/steps,u=1-t;out.push(s.type==='L'?{x:a.x+(s.x-a.x)*t,y:a.y+(s.y-a.y)*t}:
    {x:u*u*u*a.x+3*u*u*t*s.x1+3*u*t*t*s.x2+t*t*t*s.x,y:u*u*u*a.y+3*u*u*t*s.y1+3*u*t*t*s.y2+t*t*t*s.y});
  }a=s;
 }return out;
}
function supportedCap(points:Point[],top:number,width:number):boolean{
 const samples:Point[]=[];
 for(let i=0;i<7;i++){
  const y=top+width*(0.2+i*0.1);let x=-Infinity;
  for(const p of points)if(Math.abs(p.y-y)<width*0.075)x=Math.max(x,p.x);
  if(!Number.isFinite(x))return false;samples.push({x:y,y:x});
 }
 const mx=samples.reduce((s,p)=>s+p.x,0)/7,my=samples.reduce((s,p)=>s+p.y,0)/7;
 let variance=0,covariance=0;for(const p of samples){variance+=(p.x-mx)**2;covariance+=(p.x-mx)*(p.y-my);}
 const slope=covariance/variance;
 const residual=samples.map(p=>p.y-my-slope*(p.x-mx));
 const middle=(samples[2].y+samples[3].y+samples[4].y)/3,ends=(samples[0].y+samples[1].y+samples[5].y+samples[6].y)/4;
 // JPEG decoder rounding can move one sample. A genuine round cap instead
 // has coherent bowing across the whole terminal, which must remain curved.
 return Math.abs(slope)<=0.45 && residual.every(d=>Math.abs(d)<=0.15) &&
  Math.sqrt(residual.reduce((sum,d)=>sum+d*d,0)/7)<=0.1 && Math.abs(middle-ends)<=Math.max(0.08,width*0.04);
}
function orient(loop:FittedLoop,points:Point[],q:number,scale:number):FittedLoop{
 if(area(sample(loop))*area(points)<0){
  const starts=[{x:loop.startX,y:loop.startY},...loop.segments.slice(0,-1)];
  loop={...loop,segments:loop.segments.map((s,i)=>({...s,x:starts[i].x,y:starts[i].y,
   x1:s.x2,y1:s.y2,x2:s.x1,y2:s.y1,startsAtCorner:loop.segments[(i+1)%loop.segments.length].startsAtCorner})).reverse()};
 }
 const transform=(point:Point)=>{const p=rotate(point,(4-q)%4);return {x:p.x*scale,y:p.y*scale}};
 const start=transform({x:loop.startX,y:loop.startY});
 return {...loop,startX:start.x,startY:start.y,segments:loop.segments.map(s=>{
  const end=transform(s),c1=transform({x:s.x1,y:s.y1}),c2=transform({x:s.x2,y:s.y2});
  return {...s,...end,x1:c1.x,y1:c1.y,x2:c2.x,y2:c2.y};
 })};
}

/** Fit paired elliptic bowls with matching straight terminals, in any cardinal orientation. */
export function fitCompactOpenBowl(raw:Point[],scale:number):FittedLoop|null{
 if(raw.length<40 || scale<1)return null;
 const all=raw.map(p=>({x:p.x/scale,y:p.y/scale})),source=all;
 let perimeter=0;for(let i=0;i<source.length;i++)perimeter+=distance(source[i],source[(i+1)%source.length]);
 const thickness=2*Math.abs(area(source))/perimeter;
 const proposals=[];
 for(let q=0;q<4;q++){
  const points=source.map(p=>rotate(p,q)),xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
  const p:Bowl=[l,r,t,b,l+(b-t)/2,thickness];if(!valid(p))continue;
  const loss=(model:Bowl)=>valid(model)?points.reduce((sum,point)=>sum+Math.min(4,boundaryDistance(point,model)**2),0)/points.length:Infinity;
  proposals.push({q,points,p,loss,error:loss(p)});
 }
 proposals.sort((a,b)=>a.error-b.error);const proposal=proposals[0];
 if(!proposal || proposal.error>0.6)return null;
 let p=proposal.p,error=proposal.error;
 for(const step of [0.4,0.2,0.08,0.03])for(let pass=0;pass<5;pass++){
  let changed=false;
  for(let k=0;k<p.length;k++)for(const direction of [-1,1]){
   const candidate=[...p] as Bowl;candidate[k]+=step*direction;const value=proposal.loss(candidate);
   if(value<error-1e-8){p=candidate;error=value;changed=true;}
  }if(!changed)break;
 }
 if(error>0.11 || !supportedCap(proposal.points,p[2],p[5]) || !supportedCap(proposal.points,p[3]-p[5],p[5]))return null;
 const loop=commands(p),candidate=sample(loop),points=all.map(point=>rotate(point,proposal.q));
 if(Math.abs(Math.abs(area(candidate))/Math.abs(area(points))-1)>0.04)return null;
 if(points.some(point=>boundaryDistance(point,p)>0.75) ||
  candidate.some(point=>!points.some(other=>distance(point,other)<=0.75)))return null;
 return orient(loop,points,proposal.q,scale);
}

type DShape=[number,number,number,number,number]; // left, right, top, bottom, ellipse centre x
function validD(p:DShape):boolean{
 const [l,r,t,b,cx]=p,rx=r-cx,ry=(b-t)/2;
 return b-t>=3 && b-t<=18 && r-l>=4 && r-l<=25 && cx-l>(r-l)*0.3 && rx>ry*0.5 && rx<ry*1.45;
}
function dDistance(p:Point,model:DShape):number{
 const [l,r,t,b,cx]=model,cy=(t+b)/2,rx=r-cx,ry=(b-t)/2;
 let error=Math.min(segmentDistance(p,l,t,cx,t),segmentDistance(p,l,b,cx,b),segmentDistance(p,l,t,l,b));
 if(p.x>=cx){const q=Math.hypot((p.x-cx)/rx,(p.y-cy)/ry);if(q>1e-9)error=Math.min(error,Math.abs(1-1/q)*Math.hypot(p.x-cx,p.y-cy));}
 return error;
}
function dCommands(p:DShape):FittedLoop{
 const [l,r,t,b,cx]=p,cy=(t+b)/2,rx=r-cx,ry=(b-t)/2;
 return {startX:l,startY:t,segments:[
  {type:'L',x:cx,y:t,x1:0,y1:0,x2:0,y2:0,startsAtCorner:true},
  {type:'C',x:r,y:cy,x1:cx+K*rx,y1:t,x2:r,y2:cy-K*ry,startsAtCorner:false},
  {type:'C',x:cx,y:b,x1:r,y1:cy+K*ry,x2:cx+K*rx,y2:b,startsAtCorner:false},
  {type:'L',x:l,y:b,x1:0,y1:0,x2:0,y2:0,startsAtCorner:false},
  {type:'L',x:l,y:t,x1:0,y1:0,x2:0,y2:0,startsAtCorner:true}
 ],linesCount:3,curvesCount:2,cornersCount:2};
}

/** One supported flat wall, two horizontal arms and a half-ellipse; useful for small counters. */
export function fitCompactDShape(raw:Point[],scale:number):FittedLoop|null{
 if(raw.length<30 || scale<1)return null;
 const all=raw.map(p=>({x:p.x/scale,y:p.y/scale})),source=all;
 const proposals=[];
 for(let q=0;q<4;q++){
  const points=source.map(p=>rotate(p,q)),xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys),p:DShape=[l,r,t,b,r-(b-t)/2];
  if(!validD(p))continue;
  const loss=(model:DShape)=>validD(model)?points.reduce((sum,p)=>sum+dDistance(p,model)**2,0)/points.length:Infinity;
  proposals.push({q,points,p,loss,error:loss(p)});
 }
 proposals.sort((a,b)=>a.error-b.error);const proposal=proposals[0];if(!proposal || proposal.error>0.25)return null;
 let p=proposal.p,error=proposal.error;
 for(const step of [0.2,0.08,0.03])for(let pass=0;pass<5;pass++){
  let changed=false;for(let k=0;k<p.length;k++)for(const direction of [-1,1]){
   const candidate=[...p] as DShape;candidate[k]+=step*direction;const value=proposal.loss(candidate);
   if(value<error-1e-8){p=candidate;error=value;changed=true;}
  }if(!changed)break;
 }
 const points=all.map(point=>rotate(point,proposal.q));
 // Looking from the opposite side turns the supported flat wall into a cap.
 const wall=points.map(point=>({x:-point.x,y:point.y}));
 if(error>0.055 || !supportedCap(wall,p[2],p[3]-p[2]))return null;
 const loop=dCommands(p),candidate=sample(loop);
 if(Math.abs(Math.abs(area(candidate))/Math.abs(area(points))-1)>0.04 ||
  points.some(point=>dDistance(point,p)>0.45) || candidate.some(point=>!points.some(other=>distance(point,other)<=0.45)))return null;
 return orient(loop,points,proposal.q,scale);
}
