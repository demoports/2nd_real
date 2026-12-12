// Extract lossless original capture frames, without running the port.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { args, png, sha256 } from '../verify/common.mjs';
const options = args();
if (!options.capture || !options.states || !options.output) throw new Error('--capture --states --output required');
const data = JSON.parse(readFileSync(options.states));
const selections = [['second_005.avi', [574, 600]],
  ['second_006.avi', [0, 2, 3, 5, 10, 13, 14, 30, 59, 60, 61, 80, 120, 426]]];
const fixtures = [], captures = [];
mkdirSync(options.output, { recursive: true });
for (const [captureFile, frames] of selections) {
  const capture = resolve(options.capture, captureFile);
  const states = frames.map(frame => data.frames.find(state => state.file === captureFile && state.frame === frame));
  const { width, height } = states[0], size = width * height * 3;
  const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', capture, '-vf',
    `select='${frames.map(frame => `eq(n,${frame})`).join('+')}'`, '-fps_mode', 'passthrough',
    '-frames:v', String(frames.length), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
  { maxBuffer: frames.length * size + 1024 });
  if (decoded.status !== 0 || decoded.stdout.length !== frames.length * size) throw new Error(String(decoded.stderr));
  for (const [index, state] of states.entries()) {
    const rgb = decoded.stdout.subarray(index * size, (index + 1) * size);
    const file = `${captureFile.slice(7, 10)}-${state.frame}.png`;
    writeFileSync(resolve(options.output, file), png(rgb, width, height));
    fixtures.push({ file, capture: captureFile, frame: state.frame, width, height, age: state.age,
      processLocalMs: state.picMs - data.provenance.dispatchPicMs, sha256Rgb: sha256(rgb) });
  }
  captures.push({ file: captureFile, sha256: sha256(readFileSync(capture)) });
}
writeFileSync(resolve(options.output, 'frames.json'), JSON.stringify({
  source: 'Released PANICEND.EXE, DOSBox-X 2026.12.01, normal 486/fixed12019, ET4000, native VGA',
  captures, dispatchPicMs: data.provenance.dispatchPicMs, fixtures,
}, null, 2) + '\n');
