/** Experimental single-ink recovery from a white panel. Returns the original canvas if the colour model does not fit. */
function recoverInk(source, createCanvas) {
  const {width,height}=source;
  const frame=source.getContext('2d').getImageData(0,0,width,height);
  const pixels=frame.data, ink=[];
  for(let i=0;i<pixels.length;i+=4){
    if(pixels[i+3]!==255)return source;
    const x=(i/4)%width,y=Math.floor(i/4/width);
    const depth=255-Math.min(pixels[i],pixels[i+1],pixels[i+2]);
    if((x===0||x===width-1||y===0||y===height-1)&&depth>20)return source;
    if(depth>85)ink.push(i);
  }
  if(ink.length<40)return source;
  const density=i=>765-pixels[i]-pixels[i+1]-pixels[i+2];
  ink.sort((a,b)=>density(b)-density(a));
  const core=ink.slice(0,Math.max(10,Math.floor(ink.length*0.15)));
  const axis=[0,1,2].map(k=>255-core.map(i=>pixels[i+k]).sort((a,b)=>a-b)[Math.floor(core.length/2)]);
  const norm=axis.reduce((s,v)=>s+v*v,0);
  if(!norm)return source;
  const alpha=i=>Math.max(0,Math.min(1,axis.reduce((s,v,k)=>s+v*(255-pixels[i+k]),0)/norm));
  let unsupported=0;
  for(const i of ink){
    const a=alpha(i);
    if(axis.some((v,k)=>Math.abs(255-v*a-pixels[i+k])>48))unsupported++;
  }
  if(unsupported>ink.length*0.12){
    let interiors=0;
    for(const i of ink){
      if(i<width*4 || i>=pixels.length-width*4)continue;
      const near=[i-4,i+4,i-width*4,i+width*4];
      if(near.some(j=>Math.abs(density(i)-density(j))>65))continue;
      interiors++;
      if(axis.some((v,k)=>Math.abs(255-v*alpha(i)-pixels[i+k])>62))return source;
    }
    if(interiors<20)return source;
  }
  for(let i=0;i<pixels.length;i+=4){
    const a=alpha(i);
    for(let k=0;k<3;k++)pixels[i+k]=255-axis[k]*a;
  }
  const output=createCanvas(width,height);
  output.getContext('2d').putImageData(frame,0,0);
  return output;
}
module.exports={recoverInk};
