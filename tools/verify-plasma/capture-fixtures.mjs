import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { args, png, sha256 } from '../verify/common.mjs';
const options = args();
if (!options.capture || !options.output) throw new Error('--capture <native AVI007> --output <fixture directory> required');
const frames = String(options.frames ?? '0,3,491,975,1200,2325,2589').split(',').map(Number);
if (frames.some((value, i) => !Number.isInteger(value) || value < 0 || (i && value <= frames[i - 1]))) throw new Error('Frames must be increasing nonnegative integers');
const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', options.capture,
  '-vf', `select='${frames.map(frame => `eq(n,${frame})`).join('+')}'`,
  '-fps_mode', 'passthrough', '-frames:v', String(frames.length), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
{ maxBuffer: frames.length * 640 * 400 * 3 + 1024 });
if (decoded.status !== 0) throw new Error(String(decoded.stderr));
if (decoded.stdout.length !== frames.length * 640 * 400 * 3) throw new Error('Incomplete native frame decode');
mkdirSync(options.output, { recursive: true });
const fixtures = frames.map((frame, index) => {
  const rgb = decoded.stdout.subarray(index * 640 * 400 * 3, (index + 1) * 640 * 400 * 3);
  const file = `native-${String(frame).padStart(4, '0')}.png`;
  writeFileSync(resolve(options.output, file), png(rgb, 640, 400));
  return { frame, file, sha256Rgb: sha256(rgb) };
});
writeFileSync(resolve(options.output, 'native-frames.json'), `${JSON.stringify({
  capture: basename(options.capture), captureSha256: sha256(readFileSync(options.capture)),
  source: 'Unmodified released PLZPART.EXE; DOSBox-X 2026.12.01, 486/fixed12019, native VGA cadence', fixtures,
}, null, 2)}\n`);
