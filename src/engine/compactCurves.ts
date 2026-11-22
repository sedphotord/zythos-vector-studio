import type { FittedLoop, FittedSegment, TracePoint } from './classic/tracer';

type Point = TracePoint;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (x: number, y: number): Point => { const d=Math.hypot(x,y)||1;return {x:x/d,y:y/d}; };
const dot = (a: Point, b: Point) => a.x*b.x+a.y*b.y;
const lerp = (a: Point,b: Point,t:number):Point => ({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
const cross = (a:Point,b:Point) => a.x*b.y-a.y*b.x;

function resample(raw:Point[],scale:number):Point[]{
  const points=raw.map(p=>({x:p.x/scale,y:p.y/scale}));
  const cumulative=[0];for(let i=0;i<points.length;i++)cumulative.push(cumulative[i]+distance(points[i],points[(i+1)%points.length]));
  const count=Math.ceil(cumulative[points.length]/0.12),step=cumulative[points.length]/count;
  const samples:Point[]=[];let edge=0;
  for(let i=0;i<count;i++){
    const s=i*step;while(edge+1<points.length && cumulative[edge+1]<s)edge++;
    samples.push(lerp(points[edge],points[(edge+1)%points.length],(s-cumulative[edge])/(cumulative[edge+1]-cumulative[edge]||1)));
  }
  // A short symmetric filter removes restoration stair-steps without rounding
  // supported line intersections, which are reconstructed below.
  return samples.map((_,i)=>{let x=0,y=0,total=0;for(let k=-4;k<=4;k++){
    const w=Math.exp(-0.5*(k*step/0.18)**2),p=samples[(i+k+count)%count];x+=p.x*w;y+=p.y*w;total+=w;
  }return {x:x/total,y:y/total};});
}

interface Rail {start:number;end:number;a:Point;b:Point;direction:Point;cap?:boolean}
function flatCapSupported(points:Point[],a:Rail,b:Rail):boolean{
  const n=points.length,normal={x:-a.direction.y,y:a.direction.x};
  const x0=dot(a.b,normal),x1=dot(b.a,normal),width=Math.abs(x1-x0),gap=(b.start-a.end+n)%n;
  const samples:Point[]=[];
  for(let j=0;j<7;j++){
    const target=x0+(x1-x0)*(0.2+0.1*j);let height=-Infinity;
    for(let k=1;k<gap;k++){
      const p=points[(a.end+k)%n];if(Math.abs(dot(p,normal)-target)<=width*0.08)height=Math.max(height,dot(p,a.direction));
    }
    if(!Number.isFinite(height))return false;samples.push({x:target,y:height});
  }
  const mx=samples.reduce((s,p)=>s+p.x,0)/samples.length,my=samples.reduce((s,p)=>s+p.y,0)/samples.length;
  let xx=0,xy=0;for(const p of samples){xx+=(p.x-mx)**2;xy+=(p.x-mx)*(p.y-my);}
  const slope=xy/(xx||1);
  return Math.abs(slope)<0.4 && samples.every(p=>Math.abs(p.y-my-slope*(p.x-mx))<=0.1);
}
function rails(points:Point[]):Rail[]{
  const n=points.length,window=5,flags=new Int8Array(n);
  for(let i=0;i<n;i++){
    const a=points[(i-window+n)%n],p=points[i],b=points[(i+window)%n];
    const u=unit(p.x-a.x,p.y-a.y),v=unit(b.x-p.x,b.y-p.y);
    if(dot(u,v)<0.985)continue;
    const farA=points[(i-15+n)%n],farB=points[(i+15)%n];
    const longU=unit(p.x-farA.x,p.y-farA.y),longV=unit(farB.x-p.x,farB.y-p.y);
    const aa=points[(i-28+n)%n],ab=points[(i-16+n)%n],ba=points[(i+16)%n],bb=points[(i+28)%n];
    const cap=dot(unit(ab.x-aa.x,ab.y-aa.y),unit(bb.x-ba.x,bb.y-ba.y)) < -0.85;
    if(dot(longU,longV)<0.994 && !cap)continue;
    const direction=unit(b.x-a.x,b.y-a.y);
    if(Math.abs(direction.y)<0.40)flags[i]=1;
    else if(Math.abs(direction.x)<0.40)flags[i]=2;
  }
  let origin=0;while(origin<n && flags[origin])origin++;
  if(origin===n)return [];
  const out:Rail[]=[];
  for(let j=1;j<=n;){
    const start=j,kind=flags[(origin+j)%n];if(!kind){j++;continue;}
    while(j<=n && flags[(origin+j)%n]===kind)j++;
    if((j-start)*0.12<0.48)continue;
    const first=origin+start,last=origin+j-1;
    let coordinate=0;for(let k=first;k<=last;k++)coordinate+=kind===1?points[k%n].y:points[k%n].x;
    coordinate/=(last-first+1);
    const a={...points[first%n]},b={...points[last%n]};
    if(kind===1)a.y=b.y=coordinate;else a.x=b.x=coordinate;
    out.push({start:first,end:last,a,b,direction:unit(b.x-a.x,b.y-a.y)});
  }
  return out;
}

function evaluate(a:Point,c:Point,d:Point,b:Point,t:number):Point{
  const u=1-t;return {x:u*u*u*a.x+3*u*u*t*c.x+3*u*t*t*d.x+t*t*t*b.x,y:u*u*u*a.y+3*u*u*t*c.y+3*u*t*t*d.y+t*t*t*b.y};
}

// Solve the two handle lengths with fixed endpoint tangents. Recursive pieces
// share their tangent so a smooth boundary does not acquire a cusp.
function fitSpan(points:Point[],left:Point,right:Point,out:FittedSegment[],depth=0):void{
  const a=points[0],b=points[points.length-1],cumulative=[0];
  for(let i=1;i<points.length;i++)cumulative.push(cumulative[i-1]+distance(points[i-1],points[i]));
  const length=cumulative[cumulative.length-1];
  if(length<0.01)return;
  let aa=0,ab=0,bb=0,ax=0,bx=0;
  for(let i=0;i<points.length;i++){
    const t=cumulative[i]/length,u=1-t,l=3*u*u*t,r=3*u*t*t;
    const base={x:a.x*(u*u*u+l)+b.x*(r+t*t*t),y:a.y*(u*u*u+l)+b.y*(r+t*t*t)};
    const error={x:points[i].x-base.x,y:points[i].y-base.y};
    aa+=l*l;ab+=l*r*dot(left,right);bb+=r*r;ax+=l*dot(left,error);bx+=r*dot(right,error);
  }
  const determinant=aa*bb-ab*ab;
  let alpha=determinant>1e-8?(ax*bb-bx*ab)/determinant:length/3;
  let beta=determinant>1e-8?(bx*aa-ax*ab)/determinant:length/3;
  if(alpha<0.01 || beta<0.01 || alpha>length || beta>length)alpha=beta=distance(a,b)/3;
  const c={x:a.x+left.x*alpha,y:a.y+left.y*alpha},d={x:b.x+right.x*beta,y:b.y+right.y*beta};
  let maximum=0,index=points.length>>1;
  for(let i=1;i<points.length-1;i++){
    const p=evaluate(a,c,d,b,cumulative[i]/length),error=distance(p,points[i]);
    if(error>maximum){maximum=error;index=i;}
  }
  if(maximum<=0.18 || points.length<7 || depth>=8){out.push({type:'C',x1:c.x,y1:c.y,x2:d.x,y2:d.y,x:b.x,y:b.y,startsAtCorner:false});return;}
  index=Math.max(2,Math.min(points.length-3,index));
  const before=points[Math.max(0,index-3)],after=points[Math.min(points.length-1,index+3)],tangent=unit(after.x-before.x,after.y-before.y);
  fitSpan(points.slice(0,index+1),left,{x:-tangent.x,y:-tangent.y},out,depth+1);
  fitSpan(points.slice(index),tangent,right,out,depth+1);
}

/** Supported straight rails plus tangent-continuous curves, in original pixels. */
export function fitCompactCurves(raw:Point[],scale:number):FittedLoop|null{
  if(raw.length<40 || scale<1)return null;
  const points=resample(raw,scale),n=points.length;
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y),w=Math.max(...xs)-Math.min(...xs),h=Math.max(...ys)-Math.min(...ys);
  if(w<4 || h<6 || w>42 || h>42)return null;
  const lines=rails(points);if(lines.length<2)return null;
  for(let pass=0;pass<3;pass++){
    let changed=false;
    for(let i=0;i<lines.length && lines.length>=3;i++){
      const a=lines[i],middle=lines[(i+1)%lines.length],b=lines[(i+2)%lines.length];
      const width=distance(a.b,b.a),gap=(b.start-a.end+n)%n;
      if(dot(a.direction,b.direction)>-0.98 || Math.abs(dot(a.direction,middle.direction))>0.2 ||
        width<1.2 || width>3.8 || gap*0.12>width*3.3 || distance(middle.a,middle.b)>width*1.3)continue;
      if(!flatCapSupported(points,a,b))continue;
      const projection=(dot(middle.a,a.direction)+dot(middle.b,a.direction))/2;
      const da=projection-dot(a.b,a.direction),db=projection-dot(b.a,a.direction);
      if(Math.abs(da)>width*1.5 || Math.abs(db)>width*1.5)continue;
      a.b={x:a.b.x+a.direction.x*da,y:a.b.y+a.direction.y*da};
      b.a={x:b.a.x+a.direction.x*db,y:b.a.y+a.direction.y*db};a.cap=true;
      lines.splice((i+1)%lines.length,1);changed=true;break;
    }
    if(!changed)break;
  }
  for(let i=0;i<lines.length;i++){
    const a=lines[i],b=lines[(i+1)%lines.length];let gap=(b.start-a.end+n)%n;
    if(a.cap)continue;
    const width=distance(a.b,b.a),across=unit(b.a.x-a.b.x,b.a.y-a.b.y);
    if(dot(a.direction,b.direction)<-0.98 && width>=1.2 && width<=3.8 &&
      Math.abs(dot(across,a.direction))<0.45 && gap*0.12<=width*2.6+1 && flatCapSupported(points,a,b)){
      let extension=0;for(let k=1;k<gap;k++){
        const p=points[(a.end+k)%n];extension=Math.max(extension,(p.x-a.b.x)*a.direction.x+(p.y-a.b.y)*a.direction.y);
      }
      if(extension<=width*1.3){
        const projection=dot(a.b,a.direction)+extension;
        a.b={x:a.b.x+a.direction.x*extension,y:a.b.y+a.direction.y*extension};
        const shift=projection-dot(b.a,a.direction);
        b.a={x:b.a.x+a.direction.x*shift,y:b.a.y+a.direction.y*shift};a.cap=true;continue;
      }
    }
    const det=cross(a.direction,b.direction);
    if(gap*0.12>2.3 || Math.abs(det)<0.6)continue;
    const delta={x:b.a.x-a.b.x,y:b.a.y-a.b.y},t=cross(delta,b.direction)/det;
    const p={x:a.b.x+a.direction.x*t,y:a.b.y+a.direction.y*t};
    if(distance(p,a.b)>1.5 || distance(p,b.a)>1.5)continue;
    a.b=p;b.a=p;gap=0;
  }
  if(!lines.some(line=>line.cap))return null;
  const segments:FittedSegment[]=[];
  for(let i=0;i<lines.length;i++){
    const line=lines[i],next=lines[(i+1)%lines.length];
    segments.push({type:'L',x:line.b.x,y:line.b.y,x1:0,y1:0,x2:0,y2:0,startsAtCorner:true});
    if(line.cap){segments.push({type:'L',x:next.a.x,y:next.a.y,x1:0,y1:0,x2:0,y2:0,startsAtCorner:true});continue;}
    if(distance(line.b,next.a)<1e-6)continue;
    const samples=[line.b];let end=next.start;while(end<=line.end)end+=n;
    for(let k=line.end+1;k<end;k++)samples.push(points[k%n]);samples.push(next.a);
    fitSpan(samples,line.direction,{x:-next.direction.x,y:-next.direction.y},segments);
  }
  const count=segments.filter(s=>s.type==='L').length;
  const candidate:Point[]=[lines[0].a];let previous=lines[0].a;
  for(const s of segments){
    const steps=Math.max(2,Math.ceil((s.type==='L'?distance(previous,s):distance(previous,{x:s.x1,y:s.y1})+distance({x:s.x1,y:s.y1},{x:s.x2,y:s.y2})+distance({x:s.x2,y:s.y2},s))/0.12));
    for(let j=1;j<=steps;j++)candidate.push(s.type==='L'?lerp(previous,s,j/steps):evaluate(previous,{x:s.x1,y:s.y1},{x:s.x2,y:s.y2},s,j/steps));
    previous=s;
  }
  // Check against the unfiltered outline, not just the smoothed fitting samples.
  const sourceOutline=raw.map(p=>({x:p.x/scale,y:p.y/scale}));
  const signedArea=(path:Point[])=>path.reduce((sum,p,i)=>{const q=path[(i+1)%path.length];return sum+cross(p,q)},0)/2;
  if(Math.abs(signedArea(candidate)-signedArea(sourceOutline))>Math.abs(signedArea(sourceOutline))*0.04)return null;
  const near=(p:Point,path:Point[])=>path.some(q=>distance(p,q)<=0.65);
  if(!candidate.every(p=>near(p,sourceOutline)) || !sourceOutline.every(p=>near(p,candidate)))return null;
  for(let i=0;i<candidate.length-1;i++)for(let j=i+2;j<candidate.length-1;j++){
    if(i===0 && j===candidate.length-2)continue;
    const a=candidate[i],b=candidate[i+1],c=candidate[j],d=candidate[j+1];
    if(Math.max(a.x,b.x)<=Math.min(c.x,d.x) || Math.max(c.x,d.x)<=Math.min(a.x,b.x) ||
      Math.max(a.y,b.y)<=Math.min(c.y,d.y) || Math.max(c.y,d.y)<=Math.min(a.y,b.y))continue;
    const side=(p:Point,q:Point,r:Point)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
    if(side(a,b,c)*side(a,b,d)<-1e-10 && side(c,d,a)*side(c,d,b)<-1e-10)return null;
  }
  segments.forEach((s,i)=>{
    const prev=segments[(i+segments.length-1)%segments.length],start=i?segments[i-1]:lines[0].a;
    const prevStart=i>1?segments[i-2]:i===1?lines[0].a:segments[segments.length-2];
    const incoming=unit(start.x-(prev.type==='C'?prev.x2:prevStart.x),start.y-(prev.type==='C'?prev.y2:prevStart.y));
    const outgoing=unit((s.type==='C'?s.x1:s.x)-start.x,(s.type==='C'?s.y1:s.y)-start.y);
    s.startsAtCorner=dot(incoming,outgoing)<Math.cos(Math.PI/6);
  });
  return {startX:lines[0].a.x*scale,startY:lines[0].a.y*scale,segments:segments.map(s=>({...s,x:s.x*scale,y:s.y*scale,x1:s.x1*scale,y1:s.y1*scale,x2:s.x2*scale,y2:s.y2*scale})),linesCount:count,curvesCount:segments.length-count,cornersCount:segments.filter(s=>s.startsAtCorner).length};
}
