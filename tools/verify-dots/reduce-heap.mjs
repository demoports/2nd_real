// Guest allocation-neighbor RAM, observed before particle draw; never pixels.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node reduce-heap.mjs TRACE OUTPUT.json');
const samples = []; let bytes;
const hash = createHash('sha256'); const stream = fs.createReadStream(input); stream.on('data', chunk => hash.update(chunk));
for await (const line of createInterface({input:stream,crlfDelay:Infinity})) {
  if (!line.includes('"label":"background_tail"')) continue;
  const e = JSON.parse(line); assert.equal(e.process,7);
  const pointer = Buffer.from(e.dsBytes,'hex'); assert.equal(e.dsBytesOffset,0x41a8);
  assert.equal(pointer.readUInt16LE(0),0); assert.equal(pointer.readUInt16LE(2),e.fs);
  assert.equal(e.fsBytesOffset,64000); const sample = Buffer.from(e.fsBytes,'hex'); assert.equal(sample.length,1536);
  if (!bytes) bytes=sample; else assert.deepEqual(sample,bytes,'Allocator-neighbor RAM changed during particle sequence');
  samples.push({frame:e.physicalFilterValue,picMs:e.picMs,fs:e.fs,physical:e.fs*16+64000});
}
assert.deepEqual(samples.map(s=>s.frame),[1,1942,2450]);
const result = {schema:1,route:'start3',process:7,description:'Ordinary guest RAM immediately after the source halloc(64000) background allocation; source ASM can restore offscreen rows from these bytes.',traceSha256:hash.digest('hex'),samples,offset:64000,length:1536,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.toString('hex')};
fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n'); console.log(JSON.stringify({samples:result.samples,sha256:result.sha256,nonzeroBytes:bytes.filter(x=>x).length}));
