// Record the visible line/pixel-panning relationship without matching animation time.
// Usage: node tools/verify-plasma/capture-phase.mjs --capture <native AVI007>
//   --first-frame 2324 --count 3 --output tools/verify-plasma/fixtures/scanout-phase.json
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { args, probe, sha256 } from '../verify/common.mjs';

const options = args();
if (!options.capture || !options.output) throw new Error('--capture and --output are required');
const first = Number(options['first-frame'] ?? 2324);
const count = Number(options.count ?? 3);
const info = probe(options.capture);
if (info.width !== 640 || info.height !== 400) throw new Error('Expected the native 640x400 PLZ capture');
const decoded = spawnSync('ffmpeg', ['-v', 'error', '-i', options.capture,
  '-vf', `select='between(n,${first},${first + count - 1})'`, '-fps_mode', 'passthrough',
  '-frames:v', String(count), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
{ maxBuffer: count * 640 * 400 * 3 + 1024 });
if (decoded.status !== 0) throw new Error(String(decoded.stderr));
if (decoded.stdout.length !== count * 640 * 400 * 3) throw new Error('Incomplete frame decode');
const frames = [];
for (let frame = 0; frame < count; frame++) {
  const rgb = decoded.stdout.subarray(frame * 640 * 400 * 3, (frame + 1) * 640 * 400 * 3);
  const pixels = Buffer.alloc(320 * 400 * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    if (!rgb.subarray(i * 2, i * 2 + 3).equals(rgb.subarray(i * 2 + 3, i * 2 + 6))) {
      throw new Error('Capture is not an exact horizontal double');
    }
    rgb.copy(pixels, i, i * 2, i * 2 + 3);
  }
  const firstNonzeroRow = Array.from({ length: 400 }, (_, y) => y)
    .find(y => pixels.subarray(y * 960, (y + 1) * 960).some(value => value !== 0));
  const pairCounts = [0, 2].map(phase => {
    let changed = 0;
    for (let y = firstNonzeroRow; y < Math.min(firstNonzeroRow + 280, 400); y++) {
      for (let x = phase; x < 316; x += 4) for (let plane = 0; plane < 2; plane++) {
        const offset = (y * 320 + x + plane) * 3;
        changed += !pixels.subarray(offset, offset + 3).equals(pixels.subarray(offset + 6, offset + 9));
      }
    }
    return { phase, changed };
  });
  const phase = pairCounts.find(entry => entry.changed === 0)?.phase;
  if (phase === undefined || pairCounts.every(entry => entry.changed === 0)) throw new Error('Ambiguous pixel-panning phase');
  // Preserve an independently inspectable scanline, not only the derived phase.
  const sampleRow = firstNonzeroRow;
  frames.push({ captureFrame: first + frame, sha256Rgb: sha256(rgb), firstNonzeroRow,
    phase, pairCounts, sampleRow, sampleRgbBase64: pixels.subarray(sampleRow * 960, (sampleRow + 1) * 960).toString('base64') });
}
writeFileSync(options.output, `${JSON.stringify({
  capture: basename(options.capture), captureSha256: sha256(readFileSync(options.capture)),
  source: 'Released PLZPART.EXE on DOSBox-X 2026.12.01, native VGA rate, 486/fixed12019',
  sourceWidth: 320, frames,
}, null, 2)}\n`);
