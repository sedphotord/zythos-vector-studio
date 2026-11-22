import { createCanvas, get2d, type AnyCanvas } from './canvas';
import { fitStraightCutout, type FittedLoop } from './classic/tracer';

/** Restrict compression cleanup to small, sparse neutral marks on a uniform opaque panel. */
export function isCompactNeutralMark(source: AnyCanvas): boolean {
  const {width:w,height:h}=source;
  if (Math.min(w,h)<160 || Math.max(w,h)>400) return false;
  const ctx=get2d(source,true);if(!ctx)return false;
  const pixels=ctx.getImageData(0,0,w,h).data;
  const bg=[pixels[0],pixels[1],pixels[2]];
  let left=w,right=0,top=h,bottom=0,ink=0,rough=0;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const p=(y*w+x)*4,r=pixels[p],g=pixels[p+1],b=pixels[p+2];
    if(pixels[p+3]<250 || Math.max(r,g,b)-Math.min(r,g,b)>12)return false;
    const delta=Math.max(Math.abs(r-bg[0]),Math.abs(g-bg[1]),Math.abs(b-bg[2]));
    if((x===0 || y===0 || x===w-1 || y===h-1) && delta>8)return false;
    if(delta<35)continue;
    ink++;left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
    if(x>0 && y>0 && Math.abs(r-pixels[p-4])+Math.abs(r-pixels[p-w*4])>45)rough++;
  }
  return ink>w*h*0.008 && ink<w*h*0.22 && rough<ink*0.7 &&
    right-left>w*0.35 && bottom-top>=12 && (right-left)*(bottom-top)<w*h*0.4;
}

/** Remove neutral compression chips only inside a component with one overwhelming ink. */
export function cleanCompactMarkLabels(labels: Int32Array,w:number,h:number,colors:number,scale:number,background=-1): void {
  // Analyse the foreground identically with an opaque or removed panel. Restore
  // the panel only after cleanup, so keeping it cannot connect all the letters.
  if(background>=0)for(let p=0;p<labels.length;p++)if(labels[p]===background)labels[p]=-1;
  const seen=new Uint8Array(labels.length),queue=new Int32Array(labels.length),counts=new Int32Array(colors);
  const componentArea=new Int32Array(labels.length);
  for(let start=0;start<labels.length;start++){
    if(seen[start] || labels[start]<0)continue;
    let size=1;queue[0]=start;seen[start]=1;counts.fill(0);
    for(let head=0;head<size;head++){
      const p=queue[head],x=p%w;counts[labels[p]]++;
      for(const q of [x>0?p-1:-1,x+1<w?p+1:-1,p-w,p+w]){
        if(q>=0 && q<labels.length && !seen[q] && labels[q]>=0){seen[q]=1;queue[size++]=q;}
      }
    }
    let ink=0;for(let c=1;c<colors;c++)if(counts[c]>counts[ink])ink=c;
    if(size>=9*scale*scale && counts[ink]>=size*0.9)
      for(let i=0;i<size;i++)labels[queue[i]]=ink;
    for(let i=0;i<size;i++)componentArea[queue[i]]=size;
  }
  seen.fill(0);
  for(let start=0;start<labels.length;start++){
    if(seen[start] || labels[start]>=0)continue;
    let size=1,border=false,parentArea=0;queue[0]=start;seen[start]=1;counts.fill(0);
    for(let head=0;head<size;head++){
      const p=queue[head],x=p%w;
      if(x===0 || x===w-1 || p<w || p>=(h-1)*w)border=true;
      for(const q of [x>0?p-1:-1,x+1<w?p+1:-1,p-w,p+w]){
        if(q<0 || q>=labels.length)continue;
        if(labels[q]>=0){counts[labels[q]]++;parentArea=Math.max(parentArea,componentArea[q]);}
        else if(!seen[q]){seen[q]=1;queue[size++]=q;}
      }
    }
    let ink=0,total=0;for(let c=0;c<colors;c++){total+=counts[c];if(counts[c]>counts[ink])ink=c;}
    if(!border && size<4*scale*scale && size<parentArea*0.01 && counts[ink]>=total*0.95)
      for(let i=0;i<size;i++)labels[queue[i]]=ink;
  }
  if(background>=0)for(let p=0;p<labels.length;p++)if(labels[p]<0)labels[p]=background;
}

/** Remove within-ink JPEG variation before palette discovery; do not blur across ink edges. */
export function denoiseCompactMark(source: AnyCanvas): AnyCanvas {
  const w=source.width,h=source.height,ctx=get2d(source,true);if(!ctx)return source;
  const original=ctx.getImageData(0,0,w,h),pixels=original.data;
  const histogram=new Map<number,number>();let ink=0,largest=0;
  for(let p=0;p<pixels.length;p+=4){
    if(Math.max(...[0,1,2].map(k=>Math.abs(pixels[p+k]-pixels[k])))<35)continue;
    const key=(pixels[p]<<16)|(pixels[p+1]<<8)|pixels[p+2];
    const count=(histogram.get(key)??0)+1;histogram.set(key,count);largest=Math.max(largest,count);ink++;
  }
  if(largest>=ink*0.2)return source; // Already-flat artwork needs no statistical denoising.
  const out=new Uint8ClampedArray(pixels);
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
    const p=(y*w+x)*4;let weightSum=0;const sum=[0,0,0];
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      const q=p+(dy*w+dx)*4;
      const delta=(pixels[q]+pixels[q+1]+pixels[q+2]-pixels[p]-pixels[p+1]-pixels[p+2])/3;
      const weight=Math.exp(-delta*delta/(2*18**2))*(dx===0 && dy===0?2:dx===0 || dy===0?1:0.7);
      weightSum+=weight;for(let k=0;k<3;k++)sum[k]+=pixels[q+k]*weight;
    }
    for(let k=0;k<3;k++)out[p+k]=Math.round(sum[k]/weightSum);
  }
  const canvas=createCanvas(w,h),dest=get2d(canvas);if(!dest)return source;
  original.data.set(out);dest.putImageData(original,0,0);return canvas;
}

/** Fit in source pixels so restoration magnification cannot turn JPEG steps into corners. */
export function fitCompactPolygon(raw: Array<{x:number;y:number}>,scale:number) {
  const nativeScale=scale;
  const stride=Math.max(1,Math.floor(scale/2));
  scale*=1.25;
  const points=raw.filter((_,i)=>i%stride===0).map(p=>({x:p.x/scale,y:p.y/scale}));
  const fitted=fitStraightCutout(points);
  if(!fitted)return fitCompactTriangle(raw,nativeScale);
  return {...fitted,startX:fitted.startX*scale,startY:fitted.startY*scale,
    segments:fitted.segments.map(s=>({...s,x:s.x*scale,y:s.y*scale,
      x1:s.x1*scale,y1:s.y1*scale,x2:s.x2*scale,y2:s.y2*scale}))};
}

function fitCompactTriangle(raw:Array<{x:number;y:number}>,scale:number):FittedLoop|null{
  if(raw.length<12)return null;
  const points=raw.map(p=>({x:p.x/scale,y:p.y/scale}));
  const cross=(a:{x:number;y:number},b:{x:number;y:number},c:{x:number;y:number})=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  const sorted=[...points].sort((a,b)=>a.x-b.x || a.y-b.y),lower:typeof points=[],upper:typeof points=[];
  for(const p of sorted){while(lower.length>1 && cross(lower[lower.length-2],lower[lower.length-1],p)<=0)lower.pop();lower.push(p);}
  for(const p of [...sorted].reverse()){while(upper.length>1 && cross(upper[upper.length-2],upper[upper.length-1],p)<=0)upper.pop();upper.push(p);}
  const hull=lower.slice(0,-1).concat(upper.slice(0,-1));
  while(hull.length>3){let index=-1,best=Infinity;
    for(let i=0;i<hull.length;i++){const a=hull[(i+hull.length-1)%hull.length],b=hull[(i+1)%hull.length];
      const d=Math.abs(cross(a,b,hull[i]))/Math.hypot(b.x-a.x,b.y-a.y);if(d<best){best=d;index=i;}}
    if(best>0.25)return null;hull.splice(index,1);
  }
  if(hull.length!==3 || hull.some((p,i)=>Math.hypot(p.x-hull[(i+1)%3].x,p.y-hull[(i+1)%3].y)<2.3))return null;
  const area=(p:typeof points)=>p.reduce((s,a,i)=>{const b=p[(i+1)%p.length];return s+a.x*b.y-a.y*b.x},0)/2;
  if(Math.abs(Math.abs(area(hull))/Math.abs(area(points))-1)>0.03)return null;
  if(points.some(p=>!hull.some((a,i)=>{const b=hull[(i+1)%3],dx=b.x-a.x,dy=b.y-a.y,t=((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy);
    return t>=-0.02 && t<=1.02 && Math.abs(cross(a,b,p))/Math.hypot(dx,dy)<=0.3;})))return null;
  if(area(hull)*area(points)<0)hull.reverse();
  return {startX:hull[0].x*scale,startY:hull[0].y*scale,segments:hull.map((_,i)=>({type:'L',x:hull[(i+1)%3].x*scale,y:hull[(i+1)%3].y*scale,
    x1:0,y1:0,x2:0,y2:0,startsAtCorner:true})),linesCount:3,curvesCount:0,cornersCount:3};
}
