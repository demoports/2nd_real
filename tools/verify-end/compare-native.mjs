import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { createRenderer, compare, expand, png, sha256 } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
const production=process.argv.includes('--production');
const {demo,render}=await createRenderer(), effect=demo.effects.end;
const {provenance,frames}=JSON.parse(fs.readFileSync('.verification/comparison-end/states.json'));
const failures=[]; let total=0,totalPixels=0;
const captureFixtures = process.argv.includes('--fixtures'), fixtureFrames = [];
const selected = new Set([0, 5, 6, 7, 48, 49, 50, 100, 176, 177, 530, 531, 595, 602]);
if (captureFixtures) fs.mkdirSync('tools/verify-end/fixtures', { recursive: true });
for(const capture of ['second_010.avi','second_011.avi']) {
 const group=frames.filter(e=>e.capture===capture),height=group[0].height,width=height===200?320:640;
 const decoder=spawn('ffmpeg',['-v','error','-i',`.verification/reference/capture/${capture}`,'-vf',`select=between(n\\,${group[0].frame}\\,${group.at(-1).frame})`,'-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
 const done=once(decoder,'close');let pending=Buffer.alloc(0),index=0,error='';decoder.stderr.on('data',b=>error+=b);
 const size=width*height*3;
 for await(const chunk of decoder.stdout) {
  pending=Buffer.concat([pending,chunk]);
  while(pending.length>=size) {
   const state=group[index];let actual;
   if(production) actual=expand(render((provenance.dispatchPicMs+state.processLocalMs-NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs)/1000),width,height);
   else {
    const palette=Uint8Array.from(effect.assetPalette,(v,c)=>state.pass<0||c>=510?63:state.pass<=128?Math.trunc(((128-state.pass)*63+(v>>>2)*state.pass)/128):Math.trunc((v>>>2)*(192-state.pass)/64));
    const pixels=height===200?new Uint8Array(64000).fill(15):effect.presentation.pixels,rgb=Buffer.alloc(pixels.length*3);
    for(let p=0;p<pixels.length;p++)for(let c=0;c<3;c++)rgb[p*3+c]=vga6ToRgb8(palette[pixels[p]*3+c]);
    actual=expand({width:320,height,rgb},width,height);
   }
   const expected=pending.subarray(0,size),m=compare({width,height,rgb:expected},actual,{difference:false});
   if (captureFixtures && selected.has(total)) {
    const file = `end-${capture.slice(7, 10)}-${state.frame}.rgb.gz`;
    fs.writeFileSync(`tools/verify-end/fixtures/${file}`, gzipSync(expected));
    fixtureFrames.push({ ...state, width, height, file, rgbSha256: sha256(expected) });
   }
   if(!m.exact){failures.push({...state,changedPixels:m.changedPixels,bounds:m.bounds});if(failures.length<8)for(const [name,rgb]of [['reference',expected],['port',actual.rgb]])fs.writeFileSync(`.verification/comparison-end/${capture}-${state.frame}-${name}.png`,png(rgb,width,height));}
   total++;totalPixels+=width*height;index++;pending=pending.subarray(size);
  }
 }
 assert.equal((await done)[0],0,error);assert.equal(pending.length,0);assert.equal(index,group.length);
}
assert.equal(total,603);
if (captureFixtures) fs.writeFileSync('tools/verify-end/fixtures/frames.json', JSON.stringify({ provenance, frames: fixtureFrames }, null, 2) + '\n');
const result={renderer:production?'Global production EndLogoEffect':'Independent source palette/title model',scope:'All603 native END frames including inherited mode and both fades; canonical completed scan timestamps, zero tolerance, no fitted phase.',provenance,frames:total,exact:total-failures.length,totalPixels,changedPixels:failures.reduce((s,f)=>s+f.changedPixels,0),failures,captureHashes:Object.fromEntries(['second_010.avi','second_011.avi'].map(name=>[name,sha256(fs.readFileSync(`.verification/reference/capture/${name}`))])),observerEquivalence:JSON.parse(fs.readFileSync('.verification/reference/trace-end/equivalence.json'))};
fs.writeFileSync(production?'verification/end-process-comparison.json':'.verification/comparison-end/summary.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({frames:total,exact:result.exact,failures}));if(failures.length)process.exitCode=1;
