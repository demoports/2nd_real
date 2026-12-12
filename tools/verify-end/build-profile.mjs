// Validate released END palette arithmetic; derive scan availability without media input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { basename } from 'node:path';
import { createRenderer, sha256 } from '../verify/common.mjs';
const trace=process.argv[2]??'.verification/reference/trace-end/events.jsonl',output=process.argv[3]??'js/runtime/END_PACING.js';
const {demo}=await createRenderer(),effect=demo.effects.end;
const source=Uint8Array.from(effect.assetPalette,v=>v>>>2);
assert.ok(effect.asset.pixels.every(v=>v<=71));
const frames=[],canonical=new Map();
for await(const line of createInterface({input:fs.createReadStream('.verification/reference/trace-enabled/analysis/frames.jsonl'),crlfDelay:Infinity})) {
 const e=JSON.parse(line);if(e.process===21)canonical.set(`${basename(e.file)}:${e.frame}`,e);
}
const dispatches=JSON.parse(fs.readFileSync('.verification/reference/trace-enabled/analysis/dispatches.json'));
const dispatch=dispatches.find(e=>e.process===21).picMs,nextDispatch=dispatches.find(e=>e.process===22).picMs;
let waits=0,uploads=0,writes=0,pass=-1,nextComponent=0,componentCount=0;
const uploadStarts=[];
for await(const line of createInterface({input:fs.createReadStream(trace),crlfDelay:Infinity})) {
 if(!line.includes('"process":21,'))continue;const e=JSON.parse(line);
 if(e.event==='dis_return'&&e.function===1)waits++;
 if(e.event==='dac_write') {
  assert.equal(e.fullLoad,true);const component=e.index*3+e.component;
  if(component===0) {
   assert.equal(nextComponent,0);pass=uploads<2?-1:uploads-2;
   componentCount=uploads<2?765:510;
   const expectedWait=uploads<2?uploads+1:pass<=128?35+pass:519+pass-129;
   assert.equal(waits,expectedWait);uploadStarts.push({pass,picMs:e.picMs,waits,order:e.order,row:e.row});uploads++;
  }
  assert.equal(component,nextComponent);
  const expected=pass<0?63:pass<=128?Math.trunc(((128-pass)*63+source[component]*pass)/128):Math.trunc(source[component]*(192-pass)/64);
  assert.equal(e.value,expected,`Upload${uploads}, component${component}`);
  if(pass>=0)assert.equal(e.linesDone,400);
  writes++;nextComponent=(nextComponent+1)%componentCount;
 }
 if(e.event==='video_frame') {
  const key=`${basename(e.file)}:${e.frame}`,clock=canonical.get(key);assert.ok(clock,key);
  assert.equal(clock.verticalMs,e.verticalMs);assert.equal(clock.height,e.height);assert.equal(clock.width,e.width);
  if(pass>=0)assert.equal(nextComponent,0);
  frames.push({capture:basename(e.file),frame:e.frame,height:e.height,processLocalMs:clock.picMs-dispatch,pass,retainedFromRow:e.linesDone});
 }
}
assert.equal(frames.length,603);assert.equal(waits,582);assert.equal(uploads,195);assert.equal(writes,99960);assert.equal(nextComponent,0);
assert.equal(frames.filter(e=>e.height===200).length,7);
const packed=Buffer.alloc(frames.length*13);
for(const[i,e]of frames.entries()){packed.writeDoubleLE(e.processLocalMs,i*13);packed.writeInt16LE(e.pass,i*13+8);packed[i*13+10]=e.height===400?1:0;packed.writeUInt16LE(e.retainedFromRow,i*13+11);}
const provenance={route:'normal',pacing:'486dx33',process:21,inheritedProcessDurationMs:dispatch-dispatches.find(e=>e.process===20).picMs,dispatchPicMs:dispatch,nextDispatchPicMs:nextDispatch,frames:603,waits,paletteUploads:uploads,validatedDacComponents:writes,traceSha256:sha256(fs.readFileSync(trace)),canonicalClockSha256:sha256(fs.readFileSync('.verification/reference/trace-enabled/analysis/frames.jsonl')),sourceImageSha256:sha256(effect.asset.pixels),packedBytes:packed.length,packedSha256:sha256(packed)};
fs.mkdirSync('.verification/comparison-end',{recursive:true});fs.writeFileSync('.verification/comparison-end/states.json',JSON.stringify({provenance,frames,uploadStarts},null,2));
fs.writeFileSync(output,fs.readFileSync(new URL('./profile.template.js',import.meta.url),'utf8').replace('__PROVENANCE__',JSON.stringify(provenance,null,2)).replace('__PACKED__',packed.toString('base64')));console.log(JSON.stringify(provenance));
