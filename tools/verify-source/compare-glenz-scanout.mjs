// Full native source-state comparison, one fixed phase and no time search.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { GlenzEffect } from '../../js/parts/GLENZ.js';
import { GLENZ_NORMAL_486_PROVENANCE } from '../../js/runtime/GLENZ_TIMING.js';
import { decodeIndexedAsset } from '../../js/runtime/ASSETS.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { probe } from '../verify/common.mjs';

const [input = '.verification/reference/capture/second_004.avi', output] = process.argv.slice(2);
const info = probe(input);
assert.equal(info.width, 320); assert.equal(info.height, 200);
const decoder = spawn('ffmpeg', [
  '-v', 'error', '-i', input, '-vf', 'select=between(n\\,403\\,2553)',
  '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
]);
const completion = once(decoder, 'close');
let stderr = '';
decoder.stderr.on('data', bytes => { stderr += bytes.toString(); });
const background = decodeIndexedAsset(fs.readFileSync(new URL('../../data/GLENZ/FC.LBM', import.meta.url)));
const title = decodeIndexedAsset(fs.readFileSync(new URL('../../data/BEG/SRTITLE.LBM', import.meta.url)));
const effect = new GlenzEffect(background, title, { pacing: '486dx33', normal486Scanout: true });
const screen = new IndexedFramebuffer();
let pending = Buffer.alloc(0), frameCount = 0, exactFrames = 0, changedPixels = 0;
const failures = [];
for await (const chunk of decoder.stdout) {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 192000) {
    const expected = pending.subarray(0, 192000);
    pending = pending.subarray(192000);
    const time = (frameCount + 449) / 70;
    effect.render(screen, time);
    const raster = effect.presentationFrame(time);
    assert.ok(raster?.resolvedRgb6, `No calibrated scanout at frame ${frameCount + 403}`);
    let changed = 0;
    for (let pixel = 0; pixel < 64000; pixel += 1) {
      const component = pixel * 3;
      if (vga6ToRgb8(raster.resolvedRgb6[component]) !== expected[component]
          || vga6ToRgb8(raster.resolvedRgb6[component + 1]) !== expected[component + 1]
          || vga6ToRgb8(raster.resolvedRgb6[component + 2]) !== expected[component + 2]) changed += 1;
    }
    if (changed) failures.push({ captureFrame: frameCount + 403, changedPixels: changed });
    else exactFrames += 1;
    changedPixels += changed;
    frameCount += 1;
  }
}
const [status] = await completion;
assert.equal(status, 0, stderr);
assert.equal(pending.length, 0, 'Partial decoded frame');
assert.equal(frameCount, 2151, 'Incomplete native comparison');
const captureHash = createHash('sha256');
for await (const bytes of fs.createReadStream(input)) captureHash.update(bytes);
const result = {
  scope: 'Complete normal-route486 GLENZ vector source-state sequence, fixed phase; audio-clock alignment is separate.',
  capture: input, captureSha256: captureHash.digest('hex'),
  captureFrames: [403, 2553], localRetraces: [449, 2599], timing: GLENZ_NORMAL_486_PROVENANCE,
  frames: frameCount, exactFrames, totalPixels: frameCount * 64000, changedPixels, failures,
};
if (output) fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
if (changedPixels) process.exitCode = 1;
