import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer,sha256 } from '../verify/common.mjs';
import { NATIVE_486_CLOCK_PROVENANCE, NATIVE_486_SONGS, native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';
import { SecondRealityReplay } from '../../js/audio/SecondRealityReplay.js';
import { extractSecondRealityPack } from '../../js/audio/SecondRealitySoundtrack.js';
import { sceneAt } from '../../js/TIMELINE.js';
const manifest=JSON.parse(fs.readFileSync(new URL('../verify-endscroll/fixtures/frames.json',import.meta.url)));
test('native closing scroll and BIOS exit match captured pixels through the global music clock in both directions',async()=>{
  const {render}=await createRenderer();
  for(const entry of [...manifest.frames,...manifest.frames.toReversed()]) {
    const expected=gunzipSync(fs.readFileSync(new URL(`../verify-endscroll/fixtures/${entry.file}`,import.meta.url)));
    assert.equal(sha256(expected),entry.rgbSha256);
    const time=(manifest.provenance.dispatchPicMs+entry.processLocalMs-NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs)/1000;
    const actual=render(time);
    assert.equal(actual.width,entry.width);assert.equal(actual.height,entry.height);
    assert.deepEqual(actual.rgb,expected,`${entry.capture}:${entry.frame}`);
  }
  const final=manifest.frames.at(-1);
  assert.equal(sha256(render(NATIVE_486_CLOCK_PROVENANCE.durationFrames/44100).rgb),final.rgbSha256);
});
test('transport retains the final silent graphics tail without changing musical ticks or voice shutdown',()=>{
  const clock=NATIVE_486_CLOCK_PROVENANCE,last=NATIVE_486_SONGS.at(-1);
  assert.equal(clock.packedSha256,'ae1a303ebbab11be22059516f0be1fb6786351412e28b7b0b07ae4655df9243f');
  assert.equal(clock.durationFrames,Math.ceil((manifest.provenance.finalGraphicsPicMs-clock.referenceEpochPicMs)*44.1));
  assert.equal(last.startFrame+last.activeEndFrames,Math.round((clock.soundoffVoicesPicMs-clock.referenceEpochPicMs)*44.1));
  const schedule=native486SongSchedule(2);
  assert.equal(schedule.starts.at(-1)+schedule.tickFrames.at(-1),last.startFrame+last.activeEndFrames);
  const modules=extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC',import.meta.url)));
  const replay=new SecondRealityReplay(modules,44100,{program:'normal',pacing:'486dx33'});
  const start=Math.round((clock.soundoffReturnPicMs-clock.referenceEpochPicMs)*44.1);
  replay.seekFrames(start);
  const left=new Float32Array(clock.durationFrames-start+256),right=new Float32Array(left.length);
  replay.render(left,right,left.length);
  assert.ok(left.every(v=>v===0)&&right.every(v=>v===0));
  assert.equal(replay.state.position,clock.durationFrames/44100);
  assert.equal(sceneAt((clock.durationFrames-1)/44100,'normal','486dx33').ended,false);
  assert.equal(sceneAt(clock.durationFrames/44100,'normal','486dx33').ended,true);
  assert.equal(sceneAt(Infinity,'normal','486dx33').sourcePicMs,clock.endPicMs);
});
