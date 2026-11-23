const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const bank = require('./manifest.json');
assert.equal(bank.logos.length,500);
assert.equal(bank.logos.filter(row=>row.split==='calibration').length,200);
assert.equal(bank.logos.filter(row=>row.split==='evaluation').length,300);
for(const key of ['id','family','sha256'])assert.equal(new Set(bank.logos.map(row=>row[key])).size,500,key);
let count=0;
for(const row of bank.logos){
  const ref = readFileSync(join(__dirname,row.ref));
  assert.equal(createHash('sha256').update(ref).digest('hex'),row.sha256,row.id);
  for(const size of bank.sizes) for(const v of bank.variants){
    const file = join(__dirname,'inputs',row.split,row.id,size+'-'+v.id+(v.jpeg?'.jpg':'.png'));
    const bytes = readFileSync(file);
    if(v.jpeg){
      assert.equal(bytes.readUInt16BE(0),0xffd8,file);
      assert.equal(bytes.readUInt16BE(bytes.length-2),0xffd9,file);
    }else{
      assert.equal(bytes.readUInt32BE(0),0x89504e47,file);
      assert.equal(bytes.readUInt32BE(16),size,file);
      assert.equal(bytes.readUInt32BE(20),size,file);
    }
    count++;
  }
}
assert.equal(count,10000);
console.log('Verified 500 references, separate families and 10,000 inputs.');
