// Compare every PANIC capture frame at its independently observed process time.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { args, createRenderer, compare, expand, png, sha256 } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { PanicEffect } from '../../js/parts/PANIC.js';

const options = args();
if (!options.capture || !options.states || !options.output) throw new Error('--capture --states --output required');
const data = JSON.parse(readFileSync(options.states));
const output = resolve(options.output);
mkdirSync(output, { recursive: true });
const { demo } = await createRenderer();
const effect = new PanicEffect(demo.effects.panic.troll, { pacing: '486dx33', normal486Scanout: true });
const captures = [], phases = {}, failures = [];
let exact = 0, frames = 0, totalPixels = 0, changedPixels = 0;
for (const file of new Set(data.frames.map(state => state.file))) {
  const states = data.frames.filter(state => state.file === file);
  const { width, height } = states[0], size = width * height * 3;
  const first = states[0].frame, last = states.at(-1).frame;
  const capture = resolve(options.capture, file);
  const child = spawn('ffmpeg', ['-v', 'error', '-i', capture, '-vf', `select='between(n,${first},${last})'`,
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  let error = '';
  child.stderr.on('data', bytes => { error += bytes; });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(error)) : resolve());
  });
  let pending = Buffer.alloc(0), index = 0;
  for await (const chunk of child.stdout) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= size) {
      const state = states[index++];
      const scanout = effect.presentationFrame(0, { processLocalMs: state.picMs - data.provenance.dispatchPicMs });
      const rgb = Buffer.from(scanout.resolvedRgb6.map(vga6ToRgb8));
      const reference = { width, height, rgb: pending.subarray(0, size) };
      const candidate = expand({ width: scanout.width, height: scanout.height, rgb }, width, height);
      const result = compare(reference, candidate, { difference: false });
      const phase = state.age < 0 ? 'inherited' : state.age < 3 ? 'modeTransition'
        : state.age < 14 ? 'verticalSqueeze' : state.age < 61 ? 'horizontalClose' : 'pulseAndHold';
      const stat = phases[phase] ??= { frames: 0, exact: 0, changedPixels: 0 };
      stat.frames += 1; stat.changedPixels += result.changedPixels;
      if (result.exact) { exact += 1; stat.exact += 1; }
      else {
        failures.push({ file, frame: state.frame, age: state.age, ...result });
        if (failures.length <= 12) {
          writeFileSync(resolve(output, `${file}-${state.frame}-reference.png`), png(reference.rgb, width, height));
          writeFileSync(resolve(output, `${file}-${state.frame}-port.png`), png(candidate.rgb, width, height));
        }
      }
      frames += 1; totalPixels += width * height; changedPixels += result.changedPixels;
      pending = pending.subarray(size);
    }
  }
  await done;
  if (index !== states.length || pending.length) throw new Error('Incomplete capture');
  captures.push({ file, sha256: sha256(readFileSync(capture)), first, last, width, height,
    portExpansion: { x: width === 640 ? 2 : 1, y: 1 } });
}
const summary = {
  alignment: 'Original video PIC time minus original loader dispatch; canonical DIS waits; no image fit',
  dispatchPicMs: data.provenance.dispatchPicMs, traceSha256: data.provenance.traceSha256,
  scope: 'Whole PANIC process, including inherited TECHNO, mode transition, word-latch copies, pulse and loader hold.',
  captures, frames, exact, allExact: exact === frames, totalPixels, changedPixels, phases, failures,
};
writeFileSync(resolve(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log({ frames, exact, changedPixels, phases });
if (!summary.allExact) process.exitCode = 1;
