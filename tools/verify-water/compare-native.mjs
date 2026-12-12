// Exact RGB comparison using original process execution timestamps.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { args, createRenderer, compare, png, sha256 } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { WATER_NORMAL_486_PROVENANCE } from '../../js/runtime/WATER_PACING.js';

const options = args();
if (!options.capture || !options.states || !options.output) {
  throw new Error('--capture <directory> --states <reduced JSON> --output <directory> required');
}
const data = JSON.parse(readFileSync(options.states));
const output = resolve(options.output);
mkdirSync(output, { recursive: true });
const { demo } = await createRenderer({ program: 'normal' });
const effect = demo.effects.water;
effect.normal486Scanout = true;
const first = Number(options.first ?? data.provenance.firstOwnedFrame), last = Number(options.last ?? data.provenance.lastFrame);
const states = new Map(data.frames.map(frame => [frame.frame, frame]));
const capture = resolve(options.capture, 'second_008.avi');
const child = spawn('ffmpeg', ['-v', 'error', '-i', capture, '-vf', `select='between(n,${first},${last})'`,
  '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
let error = '';
child.stderr.on('data', bytes => { error += bytes; });
const done = new Promise((resolve, reject) => {
  child.on('error', reject);
  child.on('close', code => code ? reject(new Error(error)) : resolve());
});
let pending = Buffer.alloc(0), frame = first, exact = 0, changedPixels = 0;
const phases = {}, failures = [];
for await (const chunk of child.stdout) {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 192000) {
    const state = states.get(frame);
    const processLocalMs = state.picMs - data.provenance.dispatchPicMs;
    const scanout = effect.presentationFrame(0, { processLocalMs });
    const rgb = Buffer.from(scanout.resolvedRgb6.map(vga6ToRgb8));
    const reference = { width: 320, height: 200, rgb: pending.subarray(0, 192000) };
    const candidate = { width: scanout.width, height: scanout.height, rgb };
    const result = compare(reference, candidate, { difference: false });
    const phase = frame < 2600 ? 'setup' : state.age < 0 ? 'fadeInAndHold'
      : state.age < 1332 ? 'scroll' : 'fadeOut';
    const stat = phases[phase] ??= { frames: 0, exact: 0, changedPixels: 0 };
    stat.frames += 1; stat.changedPixels += result.changedPixels;
    if (result.exact) { exact += 1; stat.exact += 1; }
    else {
      failures.push({ frame, phase, age: state.age, ...result });
      if (stat.changedPixels === result.changedPixels || result.changedPixels > (stat.maxPixels ?? 0)) {
        stat.maxPixels = result.changedPixels;
        writeFileSync(resolve(output, `${phase}-reference.png`), png(reference.rgb, 320, 200));
        writeFileSync(resolve(output, `${phase}-port.png`), png(rgb, 320, 200));
      }
    }
    changedPixels += result.changedPixels;
    frame += 1;
    pending = pending.subarray(192000);
    if ((frame - first) % 1000 === 0) console.log({ frames: frame - first, exact });
  }
}
await done;
if (frame !== last + 1 || pending.length) throw new Error('Incomplete capture');
const summary = {
  alignment: 'Original video PIC time minus independently observed loader dispatch; no image fit',
  dispatchPicMs: data.provenance.dispatchPicMs,
  profilePackedSha256: WATER_NORMAL_486_PROVENANCE.packedSha256,
  traceSha256: data.provenance.traceSha256,
  capture: { file: 'second_008.avi', sha256: sha256(readFileSync(capture)), first, last },
  scope: 'WATER-owned output after BIOS clear. Corrupted-route inherited DOTS frames389–401 excluded; healthy DOTS remains visible until WATER first-visible gate.',
  visibleFrames: last - Math.max(first, data.provenance.firstVisibleFrame) + 1,
  frames: last - first + 1, exact, allExact: exact === last - first + 1,
  totalPixels: (last - first + 1) * 64000, changedPixels, phases, failures,
};
writeFileSync(resolve(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log({ frames: summary.frames, exact, changedPixels, phases });
if (!summary.allExact) process.exitCode = 1;
