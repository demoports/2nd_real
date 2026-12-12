// Full native source-state comparison; a single fixed phase, no time search.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { TunnelEffect } from '../../js/parts/TUNNEL.js';
import { TUNNEL_NORMAL_486_TIMING_PROVENANCE } from '../../js/runtime/TUNNEL_TIMING.js';
import { tunnelNormal486CompletedScans, TUNNEL_NORMAL_486_PROCESS_PROVENANCE } from '../../js/runtime/TUNNEL_PROCESS.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { probe } from '../verify/common.mjs';

const [input = '.verification/reference/capture/second_004.avi', output] = process.argv.slice(2);
const scans = tunnelNormal486CompletedScans();
const info = probe(input);
assert.equal(info.width, 320);
assert.equal(info.height, 200);
const decoder = spawn('ffmpeg', [
  '-v', 'error', '-i', input, '-vf', 'select=between(n\\,2554\\,3622)',
  '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
]);
const completion = once(decoder, 'close');
let stderr = '';
decoder.stderr.on('data', bytes => { stderr += bytes.toString(); });
const effect = new TunnelEffect({ pacing: '486dx33', normal486Scanout: true });
const screen = new IndexedFramebuffer();
let pending = Buffer.alloc(0);
let frameCount = 0;
let exactFrames = 0;
let changedPixels = 0;
const failures = [];
for await (const chunk of decoder.stdout) {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 192000) {
    const expected = pending.subarray(0, 192000);
    pending = pending.subarray(192000);
    const state = { processLocalMs: scans[frameCount] };
    effect.render(screen, 0, state);
    const raster = effect.presentationFrame(0, state);
    assert.ok(raster, `No calibrated scanout at process frame ${frameCount}`);
    let changed = 0;
    for (let pixel = 0; pixel < 64000; pixel += 1) {
      const color = raster.pixels[pixel] * 3;
      if ([0, 1, 2].some(channel => vga6ToRgb8(screen.palette[color + channel] >>> 2)
          !== expected[pixel * 3 + channel])) changed += 1;
    }
    if (changed) failures.push({ captureFrame: frameCount + 2554, changedPixels: changed });
    else exactFrames += 1;
    changedPixels += changed;
    frameCount += 1;
  }
}
const [status] = await completion;
assert.equal(status, 0, stderr);
assert.equal(pending.length, 0, 'Partial decoded frame');
assert.equal(frameCount, 1069, 'Incomplete native comparison');
const captureHash = createHash('sha256');
for await (const bytes of fs.createReadStream(input)) captureHash.update(bytes);
const result = {
  scope: 'Complete normal-route486 TUNNEL process at observed VGA completion times, including loading and all source drawing; no fitted phase.',
  capture: input, captureSha256: captureHash.digest('hex'),
  captureFrames: [2554, 3622], processClock: TUNNEL_NORMAL_486_PROCESS_PROVENANCE,
  timing: TUNNEL_NORMAL_486_TIMING_PROVENANCE,
  frames: frameCount, exactFrames, totalPixels: frameCount * 64000, changedPixels, failures,
};
if (output) fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
if (changedPixels) process.exitCode = 1;
