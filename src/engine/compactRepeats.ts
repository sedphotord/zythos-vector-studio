import {MarchingWorkspace,traceIsoContours,type TracePoint} from './classic/tracer';

interface Loop {points:TracePoint[];isHole:boolean}
const area=(points:TracePoint[])=>points.reduce((sum,p,i)=>{const q=points[(i+1)%points.length];return sum+p.x*q.y-p.y*q.x;},0)/2;
function contains(p:TracePoint,points:TracePoint[]):boolean{
  let inside=false;
  for(let i=0,j=points.length-1;i<points.length;j=i++){
    const a=points[i],b=points[j];
    if((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)inside=!inside;
  }
  return inside;
}
function signedDistance(p:TracePoint,loops:TracePoint[][]):number{
  let distance=Infinity;
  for(const loop of loops)for(let i=0;i<loop.length;i++){
    const a=loop[i],b=loop[(i+1)%loop.length],dx=b.x-a.x,dy=b.y-a.y,len=dx*dx+dy*dy;
    const t=len?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/len)):0;
    distance=Math.min(distance,Math.hypot(p.x-a.x-dx*t,p.y-a.y-dy*t));
  }
  return contains(p,loops[0]) && !loops.slice(1).some(loop=>contains(p,loop))?distance:-distance;
}

/** Joint contour fit for repeated compact glyphs: no OCR, font substitution or brand templates. */
export function harmonizeCompactRepeats(colors:Loop[][],palette:number[][],scale:number):number{
  let groups=0;
  for(let color=0;color<colors.length;color++){
    if(Math.max(...palette[color])>60)continue;
    const loops=colors[color];
    const nesting=loops.map(loop=>({loop,size:Math.abs(area(loop.points)),parent:-1}));
    nesting.forEach(entry=>{
      let size=Infinity;
      nesting.forEach((other,j)=>{if(other.size>entry.size && other.size<size && contains(entry.loop.points[0],other.loop.points)){entry.parent=j;size=other.size;}});
    });
    const candidates=nesting.filter(entry=>entry.parent<0).flatMap(entry=>{
      const outer=entry.loop,index=nesting.indexOf(entry);
      const x=outer.points.map(p=>p.x/scale),y=outer.points.map(p=>p.y/scale);
      const left=Math.min(...x),right=Math.max(...x),top=Math.min(...y),bottom=Math.max(...y);
      const width=right-left,height=bottom-top;if(width<4 || width>40 || height<8 || height>40)return [];
      const children=nesting.filter(child=>child.parent===index);
      if(children.some(child=>nesting.some(other=>other.parent===nesting.indexOf(child))))return [];
      const holes=children.map(child=>child.loop);
      const cx=(left+right)/2,cy=(top+bottom)/2;
      const local=[outer,...holes].map(loop=>loop.points.filter((_,i)=>i%Math.max(1,Math.floor(scale/3))===0).map(p=>({x:p.x/scale-cx,y:p.y/scale-cy})));
      const mask=new Uint8Array(32*40);
      for(let yy=0;yy<40;yy++)for(let xx=0;xx<32;xx++){
        const p={x:((xx+0.5)/32-0.5)*width,y:((yy+0.5)/40-0.5)*height};
        mask[yy*32+xx]=contains(p,local[0]) && !local.slice(1).some(loop=>contains(p,loop))?1:0;
      }
      return [{outer,holes,local,mask,width,height,cx,cy}];
    });
    const used=new Set<number>();
    for(let i=0;i<candidates.length;i++){
      if(used.has(i))continue;const first=candidates[i],matches=[i];
      for(let j=i+1;j<candidates.length;j++){
        const other=candidates[j];if(used.has(j) || first.holes.length!==other.holes.length ||
          Math.abs(first.width-other.width)>Math.max(0.5,first.width*0.04) ||
          Math.abs(first.height-other.height)>Math.max(0.5,first.height*0.04))continue;
        let intersection=0,union=0;
        for(let p=0;p<first.mask.length;p++){if(first.mask[p]&&other.mask[p])intersection++;if(first.mask[p]||other.mask[p])union++;}
        if(intersection/union>=0.92)matches.push(j);
      }
      if(matches.length<2)continue;
      const members=matches.map(j=>candidates[j]),resolution=4,pad=2;
      const width=Math.max(...members.map(m=>m.width)),height=Math.max(...members.map(m=>m.height));
      const w=Math.ceil((width+pad*2)*resolution),h=Math.ceil((height+pad*2)*resolution);
      const ox=-width/2-pad,oy=-height/2-pad,ws=new MarchingWorkspace(w,h);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const p={x:ox+(x+0.5)/resolution,y:oy+(y+0.5)/resolution};
        const d=members.reduce((sum,m)=>sum+signedDistance(p,m.local),0)/members.length;
        ws.set(x,y,Math.max(0,Math.min(1,0.5+d*resolution)));
      }
      const fitted=traceIsoContours(ws,0,0,w-1,h-1,0.5,1).map(points=>points.map(p=>({x:ox+p.x/resolution,y:oy+p.y/resolution})));
      // Marching traversal has no winding guarantee. Classify by containment,
      // then orient explicitly so a valid counter cannot become an outer loop.
      fitted.sort((a,b)=>Math.abs(area(b))-Math.abs(area(a)));
      const outer=fitted.slice(0,1),holes=fitted.slice(1);
      if(outer.length!==1 || holes.length!==first.holes.length ||
        holes.some((hole,i)=>!contains(hole[0],outer[0]) || holes.some((other,j)=>j!==i && contains(hole[0],other))))continue;
      if(area(outer[0])<0)outer[0].reverse();
      holes.forEach(hole=>{if(area(hole)>0)hole.reverse();});
      const originalArea=members.reduce((sum,m)=>sum+Math.abs(area(m.local[0])),0)/members.length;
      if(Math.abs(Math.abs(area(outer[0]))-originalArea)>originalArea*0.04)continue;
      const boundaries=fitted.flat();
      if(members.some(m=>boundaries.some(p=>Math.abs(signedDistance(p,m.local))>0.65)))continue;
      holes.sort((a,b)=>Math.abs(area(b))-Math.abs(area(a)));
      for(const member of members){
        member.outer.isHole=false;
        member.outer.points=outer[0].map(p=>({x:(p.x+member.cx)*scale,y:(p.y+member.cy)*scale}));
        member.holes.sort((a,b)=>Math.abs(area(b.points))-Math.abs(area(a.points)));
        member.holes.forEach((hole,j)=>{hole.isHole=true;hole.points=holes[j].map(p=>({x:(p.x+member.cx)*scale,y:(p.y+member.cy)*scale}));});
      }
      matches.forEach(j=>used.add(j));groups++;
    }
  }
  return groups;
}
