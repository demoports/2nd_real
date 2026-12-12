import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRenderer, compare, png, sha256 } from '../verify/common.mjs';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
const {render}=await createRenderer();
const {provenance,frames}=JSON.parse(fs.readFileSync('.verification/comparison-endscroll-native/states.json'));
const failures=[]; let total=0,totalPixels=0;
for(const capture of ['second_012.avi','second_013.avi']) {
 const group=frames.filter(e=>e.capture===capture),height=group[0].height,width=height===200?320:640;
 const decoder=spawn('ffmpeg',['-v','error','-i',`.verification/reference/capture/${capture}`,'-vf',`select=between(n\\,${group[0].frame}\\,${group.at(-1).frame})`,'-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
 const done=once(decoder,'close');let pending=Buffer.alloc(0),index=0,error='';decoder.stderr.on('data',b=>error+=b);
 const size=width*height*3;
 for await(const chunk of decoder.stdout) {
  pending=Buffer.concat([pending,chunk]);
  while(pending.length>=size) {
   const state=group[index];
   const actual=render((provenance.dispatchPicMs+state.processLocalMs-NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs)/1000);
   assert.equal(actual.width,width);assert.equal(actual.height,height);
   const expected=pending.subarray(0,size),m=compare({width,height,rgb:expected},actual,{difference:false});
   if(!m.exact){failures.push({...state,changedPixels:m.changedPixels,bounds:m.bounds});if(failures.length<8)for(const [name,rgb]of [['reference',expected],['port',actual.rgb]])fs.writeFileSync(`.verification/comparison-endscroll-native/${capture}-${state.frame}-${name}.png`,png(rgb,width,height));}
   total++;totalPixels+=width*height;index++;pending=pending.subarray(size);
  }
 }
 assert.equal((await done)[0],0,error);assert.equal(pending.length,0);assert.equal(index,group.length);
}
assert.equal(total,23042);
const result={renderer:'Global production EndScrollEffect',scope:'All23042 native ENDSCRL and final BIOS-exit frames, including six inherited CRED scans; canonical completed scan timestamps, zero tolerance, no fitted phase.',provenance,frames:total,exact:total-failures.length,totalPixels,changedPixels:failures.reduce((s,f)=>s+f.changedPixels,0),failures,captureHashes:Object.fromEntries(['second_012.avi','second_013.avi'].map(name=>[name,sha256(fs.readFileSync(`.verification/reference/capture/${name}`))])),observerEquivalence:JSON.parse(fs.readFileSync('.verification/reference/trace-dos-exit/equivalence.json'))};
fs.writeFileSync('verification/endscroll-comparison.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({frames:total,exact:result.exact,failures}));if(failures.length)process.exitCode=1;
