import {get2d,type AnyCanvas} from './canvas';
import {denoiseCompactMark,fitCompactPolygon} from './compactMark';
import {restoreLowResArtwork} from './classic/lowResRestore';
import {MarchingWorkspace,traceIsoContours} from './classic/tracer';
import {refineCompactPolygons} from './compactPolygons';

type Point={x:number;y:number};
type RGB=[number,number,number];
const cross=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
function hull(points:Point[]):Point[]{
  const sorted=[...points].sort((a,b)=>a.x-b.x || a.y-b.y),a:Point[]=[],b:Point[]=[];
  for(const p of sorted){while(a.length>1 && cross(a[a.length-2],a[a.length-1],p)<=0)a.pop();a.push(p);}
  for(const p of sorted.reverse()){while(b.length>1 && cross(b[b.length-2],b[b.length-1],p)<=0)b.pop();b.push(p);}
  return a.slice(0,-1).concat(b.slice(0,-1));
}
function inside(p:Point,polygon:Point[]):boolean{
  return polygon.every((a,i)=>cross(a,polygon[(i+1)%polygon.length],p)>=-1e-6);
}
function insideFrame(p:Point,frames:Point[][]):boolean{
  let hit=false;
  for(const frame of frames)for(let i=0,j=frame.length-1;i<frame.length;j=i++){
    const a=frame[i],b=frame[j];
    if((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)hit=!hit;
  }
  return hit;
}
function simplify(points:Point[]):Point[]{
  const out=hull(points);
  while(out.length>3){
    let index=-1,error=Infinity;
    for(let i=0;i<out.length;i++){
      const a=out[(i+out.length-1)%out.length],b=out[(i+1)%out.length];
      const d=Math.abs(cross(a,b,out[i]))/Math.hypot(b.x-a.x,b.y-a.y);
      if(d<error){error=d;index=i;}
    }
    if(error>1.5)break;out.splice(index,1);
  }
  return out;
}

/** Recover a missing neutral fill only if a supported polygon improves the source fit.
 * Geometry comes from the unfiltered restoration, not from its noisier extra palette.
 */
export function refineCompactPalette(labels:Int32Array,w:number,h:number,
  palette:RGB[],source:AnyCanvas,scale:number,geometry?:Array<Array<{points:Point[];sourcePolygon?:Point[]}>>):Array<{color:number;points:Point[];sourcePolygon?:Point[]}>{
  const filtered=denoiseCompactMark(source);if(filtered===source)return [];
  const recovered=restoreLowResArtwork(filtered,{maxColors:0,monochrome:false});if(!recovered)return [];
  const sw=source.width,sh=source.height,pixels=get2d(filtered,true)?.getImageData(0,0,sw,sh).data;
  if(!pixels)return [];
  // Median-like interior estimates remove dark JPEG overshoot without moving a contour.
  const used=new Set<number>();
  for(let c=0;c<palette.length;c++){
    let best=-1,error=Infinity;
    recovered.palette.forEach((rgb,i)=>{
      if(used.has(i))return;const d=rgb.reduce((s,v,k)=>s+(v-palette[c][k])**2,0);
      if(d<error){best=i;error=d;}
    });
    if(best>=0 && recovered.palette[best].every((v,k)=>Math.abs(v-palette[c][k])<=32)){
      palette[c]=[...recovered.palette[best]];used.add(best);
    }
  }
  const patches:Array<{color:number;points:Point[];vertices:Point[];sourcePolygon?:Point[]}>=[];
  const additions=recovered.palette.filter((rgb,i)=>!used.has(i) && Math.min(...rgb)>45 && Math.max(...rgb)<200 &&
    Math.max(...rgb)-Math.min(...rgb)<12 && palette.every(c=>Math.max(...rgb.map((v,k)=>Math.abs(v-c[k])))>=20));
  const native=new Int32Array(sw*sh),seen=new Uint8Array(sw*sh),queue=new Int32Array(sw*sh);
  for(let y=0;y<sh;y++)for(let x=0;x<sw;x++)native[y*sw+x]=labels[Math.min(h-1,Math.floor((y+0.5)*scale))*w+Math.min(w-1,Math.floor((x+0.5)*scale))];
  for(let seed=0;seed<native.length && additions.length;seed++){
    const color=native[seed];if(seen[seed] || color<0 || Math.min(...palette[color])<=45 || Math.max(...palette[color])>=200)continue;
    let size=1;queue[0]=seed;seen[seed]=1;let left=sw,right=0,top=sh,bottom=0;
    for(let head=0;head<size;head++){
      const p=queue[head],x=p%sw,y=Math.floor(p/sw);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      for(const q of [x>0?p-1:-1,x+1<sw?p+1:-1,p-sw,p+sw])if(q>=0 && q<native.length && !seen[q] && native[q]===color){seen[q]=1;queue[size++]=q;}
    }
    if(size<25)continue;
    const members=queue.slice(0,size),memberMask=new Uint8Array(native.length);for(const p of members)memberMask[p]=1;
    // The same fitted exterior/cutout vertices constrain both neighbouring fills.
    const x0=Math.max(0,Math.floor(left*scale)-2),y0=Math.max(0,Math.floor(top*scale)-2);
    const x1=Math.min(w-1,Math.ceil((right+1)*scale)+2),y1=Math.min(h-1,Math.ceil((bottom+1)*scale)+2);
    let contours=geometry?.[color]?.filter(loop=>loop.points.every(p=>p.x>=x0 && p.x<=x1 && p.y>=y0 && p.y<=y1)).map(loop=>loop.points);
    let offsetX=0,offsetY=0;
    if(!contours?.length){
      const ws=new MarchingWorkspace(x1-x0+1,y1-y0+1);
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)if(labels[y*w+x]===color)ws.set(x-x0,y-y0,1);
      contours=traceIsoContours(ws,0,0,x1-x0,y1-y0,0.5,2);offsetX=x0;offsetY=y0;
    }
    const frames=contours.flatMap(loop=>{
      const fitted=fitCompactPolygon(loop,scale);if(!fitted)return [];
      return [fitted.segments.map(p=>({x:(p.x+offsetX)/scale,y:(p.y+offsetY)/scale}))];
    });
    const anchors=frames.flat();
    for(const ink of additions){
      const mask=new Uint8Array(native.length),base=palette[color];
      for(const p of members){
        const d=(rgb:RGB)=>rgb.reduce((s,v,k)=>s+(pixels[p*4+k]-v)**2,0);
        if(d(ink)<d(base) && ink.every((v,k)=>Math.abs(pixels[p*4+k]-v)<=22))mask[p]=1;
      }
      const smooth=new Uint8Array(native.length);
      for(const p of members){const x=p%sw,y=Math.floor(p/sw);let votes=0;
        for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)if(x+dx>=0 && x+dx<sw && y+dy>=0 && y+dy<sh)votes+=mask[p+dy*sw+dx];
        smooth[p]=votes>=5?1:0;
      }
      const visited=new Uint8Array(native.length);
      for(const start of members){
      if(!smooth[start] || visited[start])continue;
      let count=1;queue[0]=start;visited[start]=1;
      for(let head=0;head<count;head++){
        const p=queue[head],x=p%sw;
        for(const q of [x>0?p-1:-1,x+1<sw?p+1:-1,p-sw,p+sw])if(q>=0 && q<native.length && !visited[q] && smooth[q]){visited[q]=1;queue[count++]=q;}
      }
      const group=queue.slice(0,count),groupMask=new Uint8Array(native.length);
      for(const p of group)groupMask[p]=1;
      const points=Array.from(group).map(p=>({x:p%sw+0.5,y:Math.floor(p/sw)+0.5}));
      if(points.length<14 || points.length>size*0.7)continue;
      let polygon=simplify(points);if(polygon.length<3 || polygon.length>6)continue;
      // Snap supported sides to shared exterior/cutout lines before intersecting
      // them. This recovers eroded polygon tips without painting outside a face.
      const lines=polygon.map((a,i)=>{
        const b=polygon[(i+1)%polygon.length],length=Math.hypot(b.x-a.x,b.y-a.y);
        let nx=-(b.y-a.y)/length,ny=(b.x-a.x)/length,c=nx*a.x+ny*a.y,best=1.7;
        for(const frame of frames)for(let j=0;j<frame.length;j++){
          const u=frame[j],v=frame[(j+1)%frame.length],len=Math.hypot(v.x-u.x,v.y-u.y);
          const fx=-(v.y-u.y)/len,fy=(v.x-u.x)/len;
          if(Math.abs(nx*fx+ny*fy)<0.98)continue;
          const fc=fx*u.x+fy*u.y,d=Math.abs(fx*(a.x+b.x)/2+fy*(a.y+b.y)/2-fc);
          if(d<best){best=d;nx=fx;ny=fy;c=fc;}
        }
        return {nx,ny,c};
      });
      polygon=polygon.map((p,i)=>{
        const a=lines[(i+lines.length-1)%lines.length],b=lines[i],det=a.nx*b.ny-b.nx*a.ny;
        return Math.abs(det)<0.2?p:{x:(a.c*b.ny-b.c*a.ny)/det,y:(a.nx*b.c-b.nx*a.c)/det};
      });
      polygon=polygon.map(p=>{
        let closest:Point|null=null,best=2.5;
        for(const q of anchors){const d=Math.hypot(p.x-q.x,p.y-q.y);if(d<best){best=d;closest=q;}}
        if(closest)return {...closest};
        for(const frame of frames)for(let i=0;i<frame.length;i++){
          const a=frame[i],b=frame[(i+1)%frame.length],dx=b.x-a.x,dy=b.y-a.y;
          const t=((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy);if(t<0 || t>1)continue;
          const q={x:a.x+t*dx,y:a.y+t*dy},d=Math.hypot(q.x-p.x,q.y-p.y);
          if(d<Math.min(best,1.2)){best=d;closest=q;}
        }
        return closest?{...closest}:p;
      });
      polygon=hull(polygon);if(polygon.length<3)continue;
      let before=0,after=0,disagreement=0,painted=0;
      for(const p of members){const fill=inside({x:p%sw+0.5,y:Math.floor(p/sw)+0.5},polygon);if(fill)painted++;
        if(fill!==!!groupMask[p])disagreement++;
        if(fill || groupMask[p])for(let k=0;k<3;k++){before+=(pixels[p*4+k]-base[k])**2;after+=(pixels[p*4+k]-(fill?ink[k]:base[k]))**2;}
      }
      let outside=0;
      for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
        const p={x:x+0.5,y:y+0.5};
        if(inside(p,polygon) && !(frames.length?insideFrame(p,frames):memberMask[y*sw+x]))outside++;
      }
      if(painted<14 || outside>Math.max(3,points.length*0.08) || disagreement>Math.max(6,points.length*0.3) || after>before*0.8)continue;
      let index=palette.findIndex(c=>c.every((v,k)=>v===ink[k]));if(index<0){index=palette.length;palette.push([...ink]);}
      const contour=polygon.flatMap((a,i)=>{const b=polygon[(i+1)%polygon.length],steps=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)*scale);
        return Array.from({length:steps},(_,j)=>({x:(a.x+(b.x-a.x)*j/steps)*scale,y:(a.y+(b.y-a.y)*j/steps)*scale}));});
      patches.push({color:index,points:contour,vertices:polygon});
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)if(labels[y*w+x]===color &&
        memberMask[Math.min(sh-1,Math.floor(y/scale))*sw+Math.min(sw-1,Math.floor(x/scale))] && inside({x:(x+0.5)/scale,y:(y+0.5)/scale},polygon))labels[y*w+x]=index;
      }
    }
  }
  if(geometry){const original=get2d(source,true)?.getImageData(0,0,sw,sh).data;
    const updates=original?refineCompactPolygons(geometry,palette,original,sw,sh,scale,recovered.palette):[];
    for(const update of updates)for(const patch of patches){
      const vertices=update.before.flat();
      if(!patch.vertices.every(p=>p.x>=Math.min(...vertices.map(v=>v.x))-2.5 && p.x<=Math.max(...vertices.map(v=>v.x))+2.5 &&
        p.y>=Math.min(...vertices.map(v=>v.y))-2.5 && p.y<=Math.max(...vertices.map(v=>v.y))+2.5))continue;
      const anchor=(p:Point,index:number)=>{
        let best=2.5,target=p;for(const q of update.after[index]){const d=Math.hypot(p.x-q.x,p.y-q.y);if(d<best){best=d;target=q;}}return {...target};
      };
      const moved=patch.vertices.map(p=>{
        let best=0.35,target:Point|null=null;
        update.before.forEach((frame,index)=>frame.forEach(q=>{const d=Math.hypot(p.x-q.x,p.y-q.y);if(d<best){best=d;target=anchor(q,index);}}));
        if(target)return target;
        update.before.forEach((frame,index)=>frame.forEach((a,i)=>{
          const b=frame[(i+1)%frame.length],dx=b.x-a.x,dy=b.y-a.y,t=((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy);
          if(t<0 || t>1)return;const d=Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);if(d>=Math.min(best,0.25))return;
          const aa=anchor(a,index),bb=anchor(b,index);best=d;target={x:aa.x+(bb.x-aa.x)*t,y:aa.y+(bb.y-aa.y)*t};
        }));return target??p;
      });
      const movedHull=hull(moved);if(movedHull.length<3)continue;
      patch.vertices=movedHull;
      patch.sourcePolygon=patch.vertices.map(p=>({x:p.x*scale,y:p.y*scale}));
      patch.points=patch.vertices.flatMap((a,i)=>{const b=patch.vertices[(i+1)%patch.vertices.length],steps=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)*scale);
        return Array.from({length:steps},(_,j)=>({x:(a.x+(b.x-a.x)*j/steps)*scale,y:(a.y+(b.y-a.y)*j/steps)*scale}));});
    }
  }
  return patches;
}
