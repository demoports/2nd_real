// Every completed scan owned by GLENZ, using observed process-local time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { GlenzEffect } from '../../js/parts/GLENZ.js';
import { glenzNormal486CompletedScans, GLENZ_NORMAL_486_PROCESS_PROVENANCE } from '../../js/runtime/GLENZ_PROCESS.js';
import { decodeIndexedAsset } from '../../js/runtime/ASSETS.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { probe } from '../verify/common.mjs';

const [directory = '.verification/reference/capture', output] = process.argv.slice(2);
const background = decodeIndexedAsset(fs.readFileSync(new URL('../../data/GLENZ/FC.LBM', import.meta.url)));
const title = decodeIndexedAsset(fs.readFileSync(new URL('../../data/BEG/SRTITLE.LBM', import.meta.url)));
const effect = new GlenzEffect(background, title, { pacing: '486dx33', normal486Scanout: true });
const screen = new IndexedFramebuffer(), scans = glenzNormal486CompletedScans();
const result = {
  scope: 'Every completed native scan owned by normal486 GLENZ process8. Observed PIC completion times relative to dispatch; no time search.',
  timing: GLENZ_NORMAL_486_PROCESS_PROVENANCE, frames: 0, exactFrames: 0, totalPixels: 0, changedPixels: 0, files: [], failures: [],
};
for (const [file, first, last, width, height] of [
  ['second_003.avi', 242, 741, 640, 400], ['second_004.avi', 0, 2553, 320, 200],
]) {
  const input = `${directory}/${file}`, info = probe(input);
  assert.equal(info.width, width); assert.equal(info.height, height);
  const decoder = spawn('ffmpeg', ['-v', 'error', '-i', input, '-map', '0:v:0', '-vf', `select=between(n\\,${first}\\,${last})`, '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  const completion = once(decoder, 'close');
  let stderr = '', pending = Buffer.alloc(0), count = 0, exact = 0;
  decoder.stderr.on('data', bytes => { stderr += bytes.toString(); });
  for await (const chunk of decoder.stdout) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= width * height * 3) {
      const expected = pending.subarray(0, width * height * 3);
      pending = pending.subarray(width * height * 3);
      assert.ok(result.frames < scans.length, 'Extra native frame');
      const state = { processLocalMs: scans[result.frames] };
      effect.render(screen, 0, state);
      const frame = effect.presentationFrame(0, state);
      assert.equal(frame.width, 320); assert.equal(frame.height, height);
      let changed = 0;
      for (let y = 0; y < height; y += 1) for (let x = 0; x < 320; x += 1) {
        const actualOffset = (y * 320 + x) * 3;
        const expectedOffset = (y * width + x * (width / 320)) * 3;
        if (width === 640) {
          for (let channel = 0; channel < 3; channel += 1) assert.equal(expected[expectedOffset + channel], expected[expectedOffset + 3 + channel], 'Nonduplicate native horizontal samples');
        }
        if ([0, 1, 2].some(channel => vga6ToRgb8(frame.resolvedRgb6[actualOffset + channel]) !== expected[expectedOffset + channel])) changed += 1;
      }
      if (changed) result.failures.push({ file, captureFrame: first + count, changedPixels: changed });
      else { result.exactFrames += 1; exact += 1; }
      result.changedPixels += changed;
      result.totalPixels += 320 * height;
      result.frames += 1; count += 1;
    }
  }
  const [status] = await completion;
  assert.equal(status, 0, stderr); assert.equal(pending.length, 0, 'Partial decoded frame');
  assert.equal(count, last - first + 1, 'Incomplete native range');
  const hash = createHash('sha256');
  for await (const bytes of fs.createReadStream(input)) hash.update(bytes);
  result.files.push({ file, captureFrames: [first, last], frames: count, exactFrames: exact, sha256: hash.digest('hex') });
}
assert.equal(result.frames, scans.length);
if (output) fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
if (result.changedPixels) process.exitCode = 1;
