import { get2d, type AnyCanvas } from './canvas';
import { fitStraightCutout } from './classic/tracer';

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
export function cleanCompactMarkLabels(labels: Int32Array,w:number,h:number,colors:number,scale:number): void {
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
}

/** Fit in source pixels so restoration magnification cannot turn JPEG steps into corners. */
export function fitCompactPolygon(raw: Array<{x:number;y:number}>,scale:number) {
  const stride=Math.max(1,Math.floor(scale/2));
  scale*=1.25;
  const points=raw.filter((_,i)=>i%stride===0).map(p=>({x:p.x/scale,y:p.y/scale}));
  const fitted=fitStraightCutout(points);
  if(!fitted)return null;
  return {...fitted,startX:fitted.startX*scale,startY:fitted.startY*scale,
    segments:fitted.segments.map(s=>({...s,x:s.x*scale,y:s.y*scale,
      x1:s.x1*scale,y1:s.y1*scale,x2:s.x2*scale,y2:s.y2*scale}))};
}
