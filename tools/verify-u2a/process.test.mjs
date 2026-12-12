import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import test from 'node:test';
import {createRenderer} from '../verify/common.mjs';
import {createSecondRealityEffects} from '../../js/SECONDREALITY.js';
import {U2AEffect} from '../../js/parts/VISU.js';
import {IndexedFramebuffer,vga6ToRgb8} from '../../js/runtime/VGA.js';
import {U2A_NORMAL_486_PROVENANCE as provenance,u2aNormal486CompletedScans,u2aNormal486StateAt} from '../../js/runtime/U2A_PACING.js';
import {NATIVE_486_CLOCK_PROVENANCE} from '../../js/audio/SecondRealityNativeClock.js';
const root=new URL('./fixtures/',import.meta.url);
const manifest=JSON.parse(fs.readFileSync(new URL('frames.json',root)));
function expected(entry){
 const rgb=gunzipSync(fs.readFileSync(new URL(entry.file,root)));
 assert.equal(rgb.length,320*200*3);assert.equal(createHash('sha256').update(rgb).digest('hex'),entry.rgbSha256);return rgb;
}
function render(effect,entry){
 const screen=new IndexedFramebuffer(),state={processLocalMs:entry.processLocalMs};
 effect.render(screen,0,state);assert.equal(effect.presentationFrame(0,state),null);
 const rgb=Buffer.alloc(320*200*3);
 for(let p=0;p<screen.pixels.length;p++)for(let c=0;c<3;c++)rgb[p*3+c]=vga6ToRgb8(screen.palette[screen.pixels[p]*3+c]>>>2);
 return rgb;
}

test('27 independent native U2A frames verify inherited gate, queue selection and partial plane cleanup forward and backward',async()=>{
 const {demo}=await createRenderer();assert.equal(demo.effects.u2a.normal486Scanout,true);
 for(const entry of [...manifest.frames,...manifest.frames.toReversed()])assert.deepEqual(render(demo.effects.u2a,entry),expected(entry),`U2A ${entry.captureFrame}`);
 for(const frame of [1200,1472]){
  const cold=new U2AEffect(demo.assets.scene.u2a,demo.assets.images.introShipBackground,demo.effects.alku,{pacing:'486dx33',normal486Scanout:true});
  const entry=manifest.frames.find(entry=>entry.captureFrame===frame);
  assert.deepEqual(render(cold,entry),expected(entry),`Cold seek ${frame}`);
  cold.reset();assert.deepEqual(render(cold,entry),expected(entry),`Reset seek ${frame}`);
 }
});

test('the normal music epoch selects all U2A fixtures through the complete renderer',async()=>{
 const {render:globalRender}=await createRenderer();
 for(const entry of [...manifest.frames,...manifest.frames.toReversed()]){
  const frame=globalRender((entry.picMs-NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs)/1000);
  assert.equal(frame.scene,'alkutekstit-ii');assert.equal(frame.width,320);assert.equal(frame.height,200);
  assert.deepEqual(frame.rgb,expected(entry),`Global U2A ${entry.captureFrame}`);
 }
});

test('source clock holds every completed scan and preserves the full loader gate',()=>{
 const scans=u2aNormal486CompletedScans();assert.equal(scans.length,1472);
 assert.equal(u2aNormal486StateAt(0).frame,-1);
 assert.equal(u2aNormal486StateAt(13000).phase,0);
 for(let i=0;i<scans.length-1;i++){
  assert.ok(scans[i+1]>scans[i]);assert.equal(u2aNormal486StateAt(scans[i]).frame,i);
  assert.equal(u2aNormal486StateAt((scans[i]+scans[i+1])/2).frame,i);
 }
 assert.equal(u2aNormal486StateAt(provenance.processDurationMs-0.001).owned,true);
 assert.equal(u2aNormal486StateAt(provenance.processDurationMs).owned,false);
 for(const value of [-1,NaN,Infinity])assert.throws(()=>u2aNormal486StateAt(value),RangeError);
});

test('native U2A is scoped to normal nonlooping486 and legacy PAM inheritance remains available',async()=>{
 const {demo}=await createRenderer({program:'start3'});assert.equal(demo.effects.u2a.normal486Scanout,false);
 for(const looping of [0,1]){
  const joined=createSecondRealityEffects(demo.assets,{program:'normal',pacing:'486dx33',looping,reuse:demo.effects,reuseProgram:'start3'});
  assert.notEqual(joined.u2a,demo.effects.u2a);assert.notEqual(joined.alku,demo.effects.alku);
  assert.equal(joined.u2a.normal486Scanout,looping===0);assert.equal(joined.u2a.inherited,joined.alku);
  assert.equal(joined.outta.inherited,joined.u2a);
 }
 for(const pacing of ['ideal','386dx33']){
  const effect=new U2AEffect(demo.assets.scene.u2a,demo.assets.images.introShipBackground,demo.effects.alku,{pacing,normal486Scanout:true});
  assert.equal(effect.normal486Scanout,false);
 }
 const legacy=demo.effects.u2a;
 const native=new U2AEffect(demo.assets.scene.u2a,demo.assets.images.introShipBackground,demo.effects.alku,{pacing:'486dx33',normal486Scanout:true});
 for(const time of [0,2,1000/70]){
  const a=new IndexedFramebuffer(),b=new IndexedFramebuffer();native.render(a,time);legacy.render(b,time);
  assert.deepEqual(a.pixels,b.pixels);assert.deepEqual(a.palette,b.palette);
 }
});
