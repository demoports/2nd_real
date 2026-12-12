import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRenderer, expand, compare, sha256 } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { plzNormal486CompletedScans, PLZ_NORMAL_486_PROCESS_PROVENANCE } from '../../js/runtime/PLZ_PROCESS.js';

const [directory = '.verification/reference/capture', output = 'verification/plasma-process-comparison.json'] = process.argv.slice(2);
const { demo } = await createRenderer(), effect = demo.effects.plz;
const scans = plzNormal486CompletedScans();
let index = 0, exact = 0, totalPixels = 0;
const failures = [], captures = [];
for (const [name, first, count, width, height] of [
  ['second_006.avi', 5645, 67, 320, 200], ['second_007.avi', 0, 4636, 640, 400],
]) {
  const file = `${directory}/${name}`;
  captures.push({ file, sha256: sha256(fs.readFileSync(file)), first, count });
  const child = spawn('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=between(n\\,${first}\\,${first + count - 1})`,
    '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  const done = once(child, 'close');
  let error = '', pending = Buffer.alloc(0), frame = first;
  child.stderr.on('data', bytes => { error += bytes; });
  const size = width * height * 3;
  for await (const chunk of child.stdout) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= size) {
      const reference = { width, height, rgb: pending.subarray(0, size) };
      const state = { processLocalMs: scans[index] };
      effect.render(demo.screen, 0, state);
      const raster = effect.presentationFrame(0, state);
      const actual = expand({ width: raster.width, height: raster.height,
        rgb: Buffer.from(raster.resolvedRgb6.map(vga6ToRgb8)) }, width, height);
      const metrics = compare(reference, actual, { difference: false });
      if (metrics.exact) exact += 1;
      else failures.push({ file: name, frame, changedPixels: metrics.changedPixels });
      totalPixels += width * height;
      pending = pending.subarray(size); frame += 1; index += 1;
    }
  }
  const [status] = await done;
  assert.equal(status, 0, error); assert.equal(pending.length, 0);
  assert.equal(frame, first + count);
}
assert.equal(index, scans.length);
const result = { scope: 'All normal486 PLZ process frames plus three cube scans retained during MINVBALL loading, at observed VGA completion times; no fitted phase.',
  captures, processClock: PLZ_NORMAL_486_PROCESS_PROVENANCE, frames: index, exactFrames: exact,
  totalPixels, changedPixels: failures.reduce((sum, frame) => sum + frame.changedPixels, 0), failures };
fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
if (failures.length) process.exitCode = 1;
