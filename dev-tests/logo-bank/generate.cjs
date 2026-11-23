const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Resvg } = require('@resvg/resvg-js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const root = __dirname;
const source = process.argv[2];
const revision = '875d71c5a8e4aa90a33f8b3ea15b8945de9cc183';
const sizes = [32, 48, 80, 160, 320];
const variants = [
  { id: 'transparent', margin: 0.06 },
  { id: 'white', margin: 0.06, bg: '#ffffff' },
  { id: 'margin', margin: 0.22, bg: '#ffffff' },
  { id: 'jpeg55', margin: 0.06, bg: '#ffffff', jpeg: true },
];
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const save = (file, data) => {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, data);
};

function select() {
  const catalogue = JSON.parse(fs.readFileSync(path.join(source, 'logos.json')));
  const groups = new Set(), images = new Set(), rows = [];
  const rank = row => hash('zythos-bank-1/' + row.shortname);
  catalogue.sort((a,b) => rank(a).localeCompare(rank(b)));
  for (const entry of catalogue) {
    const family = entry.shortname.split('-')[0];
    if (groups.has(family) || !/^[a-z0-9-]+$/.test(entry.shortname)) continue;
    const file = entry.files.find(f => f === entry.shortname + '.svg') || entry.files[0];
    const bytes = fs.readFileSync(path.join(source,'logos',file));
    const svg = bytes.toString();
    if (/<(?:image|text|script|linearGradient|radialGradient)\b/i.test(svg)) continue;
    const preview = new Resvg(svg,{font:{loadSystemFonts:false},fitTo:{mode:'width',value:100}}).render();
    if (preview.height > 360 || preview.height < 9) continue;
    const signature = hash(preview.pixels);
    if (images.has(signature) || !preview.pixels.some((v,i) => i%4===3 && v>128)) continue;
    groups.add(family);
    images.add(signature);
    const split = rows.length < 200 ? 'calibration' : 'evaluation';
    const ref = split + '/' + entry.shortname + '.svg';
    save(path.join(root,ref),bytes);
    rows.push({name:entry.name,id:entry.shortname,family,split,ref,file,sha256:hash(bytes)});
    if (rows.length === 500) break;
  }
  if (rows.length !== 500) throw Error('Insufficient distinct references');
  fs.copyFileSync(path.join(source,'LICENSE.txt'),path.join(root,'LICENSE-source.txt'));
  return {source:'https://github.com/gilbarbara/logos',revision,sizes,variants,logos:rows};
}

async function main() {
  const manifestFile = path.join(root,'manifest.json');
  const bank = source ? select() : JSON.parse(fs.readFileSync(manifestFile));
  const sheet = createCanvas(900,360), sheetCtx=sheet.getContext('2d');
  sheetCtx.fillStyle='white'; sheetCtx.fillRect(0,0,900,360);
  let count=0;
  for (const [index,row] of bank.logos.entries()) {
    const bytes=fs.readFileSync(path.join(root,row.ref));
    if(hash(bytes)!==row.sha256) throw Error(row.id+' reference mismatch');
    const renderer=new Resvg(bytes,{font:{loadSystemFonts:false},fitTo:{mode:'width',value:640}});
    const image=await loadImage(renderer.render().asPng());
    for(const size of bank.sizes) for(const v of bank.variants) {
      const canvas=createCanvas(size,size),ctx=canvas.getContext('2d');
      if(v.bg){ctx.fillStyle=v.bg;ctx.fillRect(0,0,size,size);}
      const scale=size*(1-2*v.margin)/Math.max(image.width,image.height);
      const w=image.width*scale,h=image.height*scale;
      ctx.drawImage(image,(size-w)/2,(size-h)/2,w,h);
      const name=size+'-'+v.id+(v.jpeg?'.jpg':'.png');
      save(path.join(root,'inputs',row.split,row.id,name),v.jpeg?canvas.toBuffer('image/jpeg',55):canvas.toBuffer('image/png'));
      count++;
      if(index<18 && size===80 && v.id==='white'){
        const x=index%6*150,y=Math.floor(index/6)*120;
        sheetCtx.drawImage(canvas,x+35,y,80,80);sheetCtx.fillStyle='#222';sheetCtx.font='14px Arial';sheetCtx.fillText(row.name,x+6,y+100,140);
      }
    }
  }
  if(source) save(manifestFile,JSON.stringify(bank,null,2)+'\n');
  save(path.join(root,'calibration-preview.png'),sheet.toBuffer('image/png'));
  console.log(bank.logos.length+' SVGs verified, '+count+' raster inputs generated');
}
main().catch(err=>{console.error(err);process.exitCode=1});
