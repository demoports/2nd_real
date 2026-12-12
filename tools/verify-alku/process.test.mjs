import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer, expand } from '../verify/common.mjs';
import { AlkuEffect, alkuPaletteFromRecipe } from '../../js/parts/ALKU.js';
import { createSecondRealityEffects } from '../../js/SECONDREALITY.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { ALKU_NORMAL_486_PROVENANCE as provenance, alkuNormal486CompletedScans, alkuNormal486StateAt } from '../../js/runtime/ALKU_PACING.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';

const root = new URL('./fixtures/', import.meta.url);
const manifest = JSON.parse(fs.readFileSync(new URL('process-frames.json', root)));
const expected = entry => {
  const bytes = gunzipSync(fs.readFileSync(new URL(entry.file, root)));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.rgbSha256);
  assert.equal(bytes.length,entry.width*entry.height*3);
  return bytes;
};
function render(effect, entry) {
  const screen = new IndexedFramebuffer(), state = { processLocalMs:entry.processLocalMs };
  effect.render(screen,0,state);
  const frame = effect.presentationFrame(0,state), rgb = Buffer.alloc(frame.pixels.length*3);
  for(let p=0;p<frame.pixels.length;p++)for(let c=0;c<3;c++)rgb[p*3+c]=vga6ToRgb8(screen.palette[frame.pixels[p]*3+c]>>>2);
  return expand({width:frame.width,height:frame.height,rgb},entry.width,entry.height).rgb;
}

test('ALKU source operations, fades, page latches and mode-switch side effects match 30 native fixtures forward and backward',async()=>{
  const {demo}=await createRenderer();
  assert.equal(demo.effects.alku.normal486Scanout,true);
  for(const entry of [...manifest.frames,...manifest.frames.toReversed()]){
    assert.deepEqual(render(demo.effects.alku,entry),expected(entry),`${entry.capture}:${entry.captureFrame}`);
  }
  for(const entry of [manifest.frames[12],manifest.frames.at(-3)]){
    const cold=new AlkuEffect(demo.assets.images,{pacing:'486dx33',normal486Scanout:true});
    assert.deepEqual(render(cold,entry),expected(entry),'Cold seek must reproduce source memory');
  }
});

test('native music clock selects all ALKU fixtures through the complete renderer',async()=>{
  const {render:globalRender}=await createRenderer();
  for(const entry of [...manifest.frames,...manifest.frames.toReversed()]){
    const time=(entry.picMs-NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs)/1000;
    const frame=globalRender(time);
    assert.equal(frame.scene,'alkutekstit-i');
    assert.deepEqual(expand(frame,entry.width,entry.height).rgb,expected(entry),`${entry.capture}:${entry.captureFrame}`);
  }
});

test('source profile holds the last completed scan, bounds process ownership, and rejects invalid times',()=>{
  const scans=alkuNormal486CompletedScans();assert.equal(scans.length,5609);
  assert.equal(alkuNormal486StateAt(0).frame,-1);
  for(let i=0;i<scans.length-1;i++){
    assert.ok(scans[i+1]>scans[i]);
    assert.equal(alkuNormal486StateAt(scans[i]).frame,i);
    assert.equal(alkuNormal486StateAt((scans[i]+scans[i+1])/2).frame,i);
  }
  assert.equal(alkuNormal486StateAt(provenance.processDurationMs-0.001).owned,true);
  assert.equal(alkuNormal486StateAt(provenance.processDurationMs).owned,false);
  for(const value of [-1,NaN,Infinity])assert.throws(()=>alkuNormal486StateAt(value),RangeError);
});

test('terminal copper fade preserves unsigned byte carry before six-bit DAC masking',async()=>{
  const {demo}=await createRenderer(),palettes=demo.effects.alku.palettes;
  const accumulator=Uint8Array.from(palettes.base6),fraction=new Uint8Array(768);
  // The released busy loop restarts counter64 without reinitializing fadepal.
  // Exercise both directions and two wraps against independent byte arithmetic.
  let net=0;
  for(const direction of [...Array(140).fill(-1),...Array(250).fill(1),...Array(100).fill(-1)]){
    net+=direction;
    for(let c=0;c<768;c++){
      const word=((palettes.text6[c]-palettes.base6[c])*4*direction)&65535;
      const sum=fraction[c]+(word&255);fraction[c]=sum&255;
      accumulator[c]=(accumulator[c]+(word>>>8)+(sum>255?1:0))&255;
    }
    assert.deepEqual(alkuPaletteFromRecipe(palettes,8,net),Uint8Array.from(accumulator,v=>v&63));
  }
});

test('ALKU native timing is opt-in and excluded from partial starts, other machines and looping joins',async()=>{
  const {demo}=await createRenderer({program:'start3'});
  const joined=createSecondRealityEffects(demo.assets,{program:'normal',pacing:'486dx33',looping:1,reuse:demo.effects,reuseProgram:'start3'});
  assert.equal(demo.effects.alku.normal486Scanout,false);assert.equal(joined.alku.normal486Scanout,false);
  assert.notEqual(joined.alku,demo.effects.alku);assert.notEqual(joined.u2a,demo.effects.u2a);
  for(const pacing of ['ideal','386dx33'])assert.equal(new AlkuEffect(demo.assets.images,{pacing,normal486Scanout:true}).normal486Scanout,false);
  const native=new AlkuEffect(demo.assets.images,{pacing:'486dx33',normal486Scanout:true});
  const legacy=new AlkuEffect(demo.assets.images,{pacing:'486dx33'});
  const a=new IndexedFramebuffer(),b=new IndexedFramebuffer();native.render(a,44);legacy.render(b,44);
  assert.deepEqual(a.pixels,b.pixels);assert.deepEqual(a.palette,b.palette);
  assert.deepEqual(native.presentationFrame(44).pixels,legacy.presentationFrame(44).pixels);
});
