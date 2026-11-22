const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),{Module}=require('node:module'),{build}=require('esbuild');
const {createCanvas,loadImage}=require('@napi-rs/canvas'),{Resvg}=require('@resvg/resvg-js');
global.OffscreenCanvas=function(w,h){return createCanvas(w,h)};
async function main(){
 const baseline=process.argv[2]??'97dc31f',tag=process.argv[3]??'v3';
 if(!/^v\d+$/.test(tag))throw Error('Expected a version tag such as v4');
 const image=await loadImage('dev-tests/detail-calibration/cursor-source.jpg'),source=createCanvas(image.width,image.height);source.getContext('2d').drawImage(image,0,0);
 const params={presetId:'logo',colorCount:0,curveSmoothing:70,pathPrecision:8,minArea:8,cornerAngle:50,preBlur:0,removeBg:false,antiGap:true,monochromeMode:false};
 const sheet=createCanvas(1240,490),ctx=sheet.getContext('2d');ctx.fillStyle='#f7f8fa';ctx.fillRect(0,0,sheet.width,sheet.height);
 const measurements=[];
 for(let i=0;i<2;i++){
  const plugins=i?[]:[{name:'previous-release',setup(b){b.onLoad({filter:/(classic[\\/]vectorizer|compactPalette|compactCurves|compactMark|compactRepeats)\.ts$/},args=>({contents:execFileSync('git',['show',baseline+':'+path.relative(process.cwd(),args.path).replaceAll('\\','/')],{encoding:'utf8'}),loader:'ts'}));}}];
  const module=new Module(__filename);module._compile((await build({entryPoints:['src/engine/classic/vectorizer.ts'],bundle:true,write:false,platform:'node',format:'cjs',plugins})).outputFiles[0].text,__filename+'.bundle.cjs');
  const result=module.exports.vectorizeSourceCanvas(source,params),x=20+i*620;
  fs.writeFileSync('dev-tests/detail-calibration/cursor-'+tag+'-'+(i?'current':'baseline')+'.svg',result.svgString);
  measurements.push({version:i?'current':baseline,...result.stats});
  const raster=await loadImage(new Resvg(result.svgString,{fitTo:{mode:'width',value:image.width*8}}).render().asPng());
  ctx.fillStyle='#17212b';ctx.font='bold 22px Arial';ctx.fillText(i?'Nuevo ajuste':'Versión anterior',x,32);
  ctx.font='15px Arial';ctx.fillText(result.stats.totalNodes+' nodos · '+result.layers.length+' colores',x,57);
  ctx.drawImage(raster,18*8,67*8,154*8,39*8,x,80,580,147);
  ctx.fillStyle='#17212b';ctx.font='bold 18px Arial';ctx.fillText('Rayos X: contornos y nodos',x,280);
  const outline='<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 67 154 39" width="1160" height="294">'+result.wireframePaths.map(d=>'<path d="'+d+'" fill="#4073ad" fill-opacity=".08" fill-rule="evenodd" stroke="#1469af" stroke-width=".12"/>').join('')+result.nodes.map(p=>'<circle cx="'+p.x+'" cy="'+p.y+'" r=".20" fill="'+(p.isCorner?'#df7045':'#1469af')+'"/>').join('')+'</svg>';
  const wireframe=await loadImage(new Resvg(outline,{background:'#fff'}).render().asPng());ctx.drawImage(wireframe,x,305,580,147);
 }
 fs.writeFileSync('dev-tests/detail-calibration/cursor-'+tag+'-comparison.png',sheet.toBuffer('image/png'));
 fs.writeFileSync('dev-tests/detail-calibration/cursor-'+tag+'-measurements.json',JSON.stringify(measurements,null,2));
 console.log(JSON.stringify(measurements.map(({version,totalNodes,totalPaths,ellipsesCount,elapsedMs})=>({version,totalNodes,totalPaths,ellipsesCount,elapsedMs}))));
}
main().catch(e=>{console.error(e);process.exitCode=1});
