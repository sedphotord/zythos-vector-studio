/** Test whether a light panel contains one dominant saturated ink. */
function singleHue(source){
  const {width,height}=source, pixels=source.getContext('2d').getImageData(0,0,width,height).data;
  const hues=new Array(12).fill(0);
  let chromatic=0, neutral=0, borderOutliers=0;
  for(let i=0;i<pixels.length;i+=4){
    const r=pixels[i],g=pixels[i+1],b=pixels[i+2],max=Math.max(r,g,b),min=Math.min(r,g,b);
    if(pixels[i+3]!==255)return false;
    const x=i/4%width,y=Math.floor(i/4/width);
    if((!x||!y||x===width-1||y===height-1)&&min<215)borderOutliers++;
    const chroma=max-min;
    if(chroma<60){if(max<150)neutral++;continue;}
    const hue=max===r?(g-b)/chroma:max===g?(b-r)/chroma+2:(r-g)/chroma+4;
    hues[(Math.round(hue*2)+12)%12]++;
    chromatic++;
  }
  if(borderOutliers>(width+height)*0.05)return false;
  if(chromatic<width*height*0.04 || neutral>chromatic*.01)return false;
  const peak=hues.indexOf(Math.max(...hues));
  return hues[peak]>=chromatic*.9 && hues[peak]+hues[(peak+1)%12]+hues[(peak+11)%12]>=chromatic*.995;
}
module.exports={singleHue};
