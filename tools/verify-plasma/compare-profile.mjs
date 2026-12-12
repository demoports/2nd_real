// Compare the physical plasma scanout at every independently traced retrace.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { args, createRenderer, expand, compare, sha256, png } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { PLZ_486_FRAME_COUNT } from '../../js/runtime/PLZ_PACING.js';

const options = args();
if (!options.capture || !options.output) throw new Error('--capture <native AVI007> --output <directory> required');
const full = Boolean(options.full);
const maximum = full ? 4636 : PLZ_486_FRAME_COUNT;
const count = Number(options.count ?? maximum);
if (!Number.isInteger(count) || count < 1 || count > maximum) {
  throw new Error(`--count must be an integer from 1 to ${maximum}`);
}
const renderer = await createRenderer();
const effect = renderer.demo.effects.plz;
effect.normal486Scanout = true;
const directory = resolve(options.output);
mkdirSync(directory, { recursive: true });
const child = spawn('ffmpeg', ['-v', 'error', '-i', options.capture, '-frames:v', String(count), '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
let error = '';
child.stderr.on('data', chunk => { error += chunk; });
const completion = new Promise((resolve, reject) => {
  child.on('error', reject);
  child.on('close', code => code === 0 ? resolve() : reject(new Error(error)));
});
const size = 640 * 400 * 3;
let pending = Buffer.alloc(0), frame = 0, exact = 0, worst = null;
const failures = [];
for await (const chunk of child.stdout) {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= size) {
    const reference = { width: 640, height: 400, rgb: pending.subarray(0, size) };
    const scanout = effect.presentationFrame(frame / 70);
    const rgb = Buffer.alloc(scanout.resolvedRgb6.length);
    for (let i = 0; i < rgb.length; i++) rgb[i] = vga6ToRgb8(scanout.resolvedRgb6[i]);
    const candidate = expand({ width: 320, height: 400, rgb }, 640, 400);
    const metrics = compare(reference, candidate, { difference: false });
    if (metrics.exact) exact++;
    else {
      failures.push({ frame, ...metrics });
      if (!worst || metrics.changedPixels > worst.changedPixels) {
        worst = { frame, ...metrics };
        writeFileSync(resolve(directory, 'worst-reference.png'), png(reference.rgb, 640, 400));
        writeFileSync(resolve(directory, 'worst-port.png'), png(candidate.rgb, 640, 400));
      }
    }
    frame++;
    if (frame % 200 === 0) console.log(JSON.stringify({ frames: frame, exact, failed: failures.length }));
    pending = pending.subarray(size);
  }
}
await completion;
if (frame !== count || pending.length) throw new Error('Incomplete reference decode');
const result = { capture: options.capture, captureSha256: sha256(readFileSync(options.capture)),
  alignment: 'Each captured frame uses its traced plasma retrace or released cube clock; no image fit or audio correlation',
  width: 640, height: 400, frames: frame, exact, allExact: exact === frame,
  totalPixels: frame * 640 * 400, changedPixels: failures.reduce((n, f) => n + f.changedPixels, 0),
  worst, failures };
writeFileSync(resolve(directory, 'summary.json'), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ frames: frame, exact, allExact: result.allExact, changedPixels: result.changedPixels, worst }));
if (!result.allExact) process.exitCode = 1;
