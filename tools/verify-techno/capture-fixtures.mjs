// Extract original frames, with independent process timestamps, for regression.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { args, png, sha256 } from '../verify/common.mjs';
const options = args();
if (!options.capture || !options.states || !options.output) throw new Error('--capture --states --output required');
const timing = JSON.parse(readFileSync(options.states));
const cases = [
  ['second_004.avi', [3630,3700,3899,4000,4877,4936,5069,5634,6331,6983,7000,7023],320,200],
  ['second_005.avi', [0,55,100,130,573],640,400],
];
mkdirSync(options.output, { recursive: true });
const fixtures = [];
for (const [file, frames, width, height] of cases) {
  const capture = resolve(options.capture, file), size = width * height * 3;
  const decoded = spawnSync('ffmpeg', ['-v','error','-i',capture,'-vf',
    `select='${frames.map(frame => `eq(n,${frame})`).join('+')}'`,
    '-fps_mode','passthrough','-frames:v',String(frames.length),'-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
  { maxBuffer: frames.length * size + 1024 });
  if (decoded.status !== 0 || decoded.stdout.length !== frames.length * size) throw new Error(String(decoded.stderr));
  for (let i = 0; i < frames.length; i++) {
    const rgb = decoded.stdout.subarray(i * size, (i + 1) * size), frame = frames[i];
    const name = `${file.slice(7,10)}-${frame}.png`;
    const state = timing.frames.find(entry => entry.file === file && entry.frame === frame);
    writeFileSync(resolve(options.output, name), png(rgb, width, height));
    fixtures.push({ file: name, capture: file, frame, width, height, localFrame: state.localFrame,
      processLocalMs: state.picMs - timing.dispatchPicMs, sha256Rgb: sha256(rgb) });
  }
}
writeFileSync(resolve(options.output, 'frames.json'), JSON.stringify({
  source: 'Unmodified released TECHNO.EXE, DOSBox-X 2026.12.01, normal 486/fixed12019, ET4000, native VGA',
  dispatchPicMs: timing.dispatchPicMs, fixtures,
}, null, 2) + '\n');
