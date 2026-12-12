// Compare the production source replay against every native process3 graphics frame.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRenderer, expand, compare, codeState, sha256 } from '../verify/common.mjs';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { ALKU_NORMAL_486_PROVENANCE } from '../../js/runtime/ALKU_PACING.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';

const canonical = fs.readFileSync('.verification/reference/trace-enabled/analysis/frames.jsonl', 'utf8')
  .trim().split('\n').map(JSON.parse).filter(frame => frame.process === 3 && [320, 640].includes(frame.width));
assert.equal(canonical.length, 5609);
const { demo, render: renderGlobal } = await createRenderer();
const effect = demo.effects.alku;
assert.equal(effect.normal486Scanout, true, 'Registry must enable the normal486 process clock');
const globalClock = process.argv.includes('--global');
const screen = new IndexedFramebuffer();
function render(frame) {
  if (globalClock) return expand(renderGlobal(
    (frame.picMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000,
  ), frame.width, frame.height);
  const state = { processLocalMs: frame.picMs - ALKU_NORMAL_486_PROVENANCE.dispatchPicMs };
  effect.render(screen, 0, state);
  const raster = effect.presentationFrame(0, state);
  const rgb = Buffer.alloc(raster.pixels.length * 3);
  for (let p = 0; p < raster.pixels.length; p++) for (let c = 0; c < 3; c++) {
    rgb[p * 3 + c] = vga6ToRgb8(screen.palette[raster.pixels[p] * 3 + c] >>> 2);
  }
  return expand({ width: raster.width, height: raster.height, rgb }, frame.width, frame.height);
}
let index = 0, exact = 0;
const mismatches = [], files = [];
for (const [avi, count, width, height] of [['001',5599,640,400], ['002',10,320,200]]) {
  const path = `.verification/reference/capture/second_${avi}.avi`;
  files.push({ path, frames: count, sha256: sha256(fs.readFileSync(path)) });
  const child = spawn('ffmpeg', ['-v','error','-i',path,'-frames:v',String(count),
    '-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
  const completion = once(child, 'close');
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; });
  let pending = Buffer.alloc(0), received = 0;
  const bytes = width * height * 3;
  for await (const chunk of child.stdout) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= bytes) {
      assert.ok(received < count, 'Decoder produced extra frames');
      const reference = pending.subarray(0,bytes); pending = pending.subarray(bytes);
      const frame = canonical[index++];
      assert.equal(frame.frame, received++);
      assert.equal(frame.width,width); assert.equal(frame.height,height);
      const result = compare({ width, height, rgb: reference }, render(frame), { difference:false });
      if (result.exact) exact++;
      else mismatches.push({ capture:avi, frame:frame.frame, picMs:frame.picMs,
        changedPixels:result.changedPixels, rmse:result.rmse, bounds:result.bounds });
    }
  }
  const [exitCode, signal] = await completion;
  assert.equal(signal,null); assert.equal(exitCode,0,stderr);
  assert.equal(pending.length,0,'Partial RGB frame'); assert.equal(received,count);
}
assert.equal(index,canonical.length);
const report = { scope:'All normal486 ALKU graphics-owned completed scanouts; boot text mode excluded. Native RGB, integer horizontal duplication only.',
  globalClock, code:codeState(), files, frames:index, exact, passed:exact===index, mismatches };
fs.writeFileSync(`verification/alku-${globalClock ? 'global-' : ''}full-comparison.json`,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({ frames:index, exact, mismatches:mismatches.length, first:mismatches.slice(0,12) }));
assert.equal(mismatches.length,0);
