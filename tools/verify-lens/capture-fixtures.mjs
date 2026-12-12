// Extract unmodified emulator frames; the port does not generate these fixtures.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { args, png, sha256 } from '../verify/common.mjs';

const options = args();
if (!options.capture || !options.states || !options.output) throw new Error('--capture --states --output required');
const data = JSON.parse(readFileSync(options.states));
const frames = [2438, 2446, 2447, 2448, 2462, 2463, 2464, 2470, 2494, 2918, 2935, 2971, 2988, 3100, 3378, 3641, 3642, 3643, 3644, 3655, 4000, 5515, 5639, 5644];
const capture = resolve(options.capture, 'second_006.avi');
const size = 320 * 200 * 3;
const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', capture, '-vf',
  `select='${frames.map(frame => `eq(n,${frame})`).join('+')}'`, '-fps_mode', 'passthrough',
  '-frames:v', String(frames.length), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
{ maxBuffer: frames.length * size + 1024 });
if (decoded.status !== 0 || decoded.stdout.length !== frames.length * size) throw new Error(String(decoded.stderr));
mkdirSync(options.output, { recursive: true });
const fixtures = frames.map((frame, i) => {
  const rgb = decoded.stdout.subarray(i * size, (i + 1) * size);
  const file = `006-${frame}.png`;
  const state = data.frames.find(entry => entry.frame === frame);
  writeFileSync(resolve(options.output, file), png(rgb, 320, 200));
  return { file, capture: 'second_006.avi', frame, width: 320, height: 200,
    processLocalMs: state.picMs - data.provenance.dispatchPicMs, sha256Rgb: sha256(rgb) };
});
writeFileSync(resolve(options.output, 'frames.json'), JSON.stringify({
  source: 'Released LNS&ZOOM.EXE, DOSBox-X 2026.12.01, normal 486/fixed12019, ET4000, native VGA',
  captureSha256: sha256(readFileSync(capture)), dispatchPicMs: data.provenance.dispatchPicMs, fixtures,
}, null, 2) + '\n');
