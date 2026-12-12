// Strict native comparison; source time comes only from the canonical base trace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRenderer,compare,codeState,sha256} from '../verify/common.mjs';
import {IndexedFramebuffer,vga6ToRgb8} from '../../js/runtime/VGA.js';
import {U2A_NORMAL_486_PROVENANCE as provenance} from '../../js/runtime/U2A_PACING.js';
import {NATIVE_486_CLOCK_PROVENANCE} from '../../js/audio/SecondRealityNativeClock.js';
const source=JSON.parse(fs.readFileSync('.verification/reference/u2a-source.json'));
const frames=fs.readFileSync('.verification/reference/trace-enabled/analysis/frames.jsonl','utf8').trim().split('\n').map(JSON.parse).filter(frame=>frame.process===4);
assert.equal(frames.length,1472);
const {demo,render:renderGlobal}=await createRenderer();
const effect=demo.effects.u2a,screen=new IndexedFramebuffer();
const globalClock=process.argv.includes('--global');
assert.equal(effect.normal486Scanout,true,'Registry must enable the native process clock');
assert.deepEqual(source.dac.map(event=>event.value),Array.from(effect.palette,v=>v>>>2),'Released DAC values must equal source scene palette');
function render(frame){
 if(globalClock)return renderGlobal((frame.picMs-NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs)/1000);
 effect.render(screen,0,{processLocalMs:frame.picMs-provenance.dispatchPicMs});
 const rgb=Buffer.alloc(320*200*3);
 for(let p=0;p<screen.pixels.length;p++)for(let c=0;c<3;c++)rgb[p*3+c]=vga6ToRgb8(screen.palette[screen.pixels[p]*3+c]>>>2);
 return{width:320,height:200,rgb};
}
const path='.verification/reference/capture/second_002.avi';
const child=spawn('ffmpeg',['-v','error','-i',path,'-vf','select=between(n\\,10\\,1481)','-frames:v','1472','-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
const exited=once(child,'close');let stderr='';child.stderr.on('data',chunk=>{stderr+=chunk;});
let pending=Buffer.alloc(0),index=0,exact=0;const mismatches=[],bytes=320*200*3;
for await(const chunk of child.stdout){
 pending=Buffer.concat([pending,chunk]);
 while(pending.length>=bytes){
  assert.ok(index<frames.length);const frame=frames[index++];assert.equal(frame.frame,index+9);
  const reference=pending.subarray(0,bytes);pending=pending.subarray(bytes);
  const metrics=compare({width:320,height:200,rgb:reference},render(frame),{difference:false});
  if(metrics.exact)exact++;
  else mismatches.push({captureFrame:frame.frame,picMs:frame.picMs,changedPixels:metrics.changedPixels,rmse:metrics.rmse,bounds:metrics.bounds});
 }
}
const [code,signal]=await exited;assert.equal(code,0,stderr);assert.equal(signal,null);assert.equal(pending.length,0);assert.equal(index,frames.length);
const report={scope:'All normal486 U2A process frames at canonical source time. Unscaled native RGB, no alignment search.',globalClock,
 validatedDacComponents:source.dac.length,dac6Sha256:sha256(Buffer.from(source.dac.map(event=>event.value))),
 code:codeState(),capture:{path,sha256:sha256(fs.readFileSync(path)),firstFrame:10,lastFrame:1481},frames:index,exact,passed:exact===index,mismatches};
fs.writeFileSync(`verification/u2a-${globalClock?'global-':''}full-comparison.json`,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({frames:index,exact,mismatches:mismatches.length,first:mismatches.slice(0,12)}));
assert.equal(exact,index);
