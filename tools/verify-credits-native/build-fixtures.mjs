import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { sha256 } from '../verify/common.mjs';
import { decodeRgb, videoInventory } from '../verify/native-reference.mjs';
const [profilePath, captureDirectory, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: node build-fixtures.mjs PROFILE.json CAPTURE_DIRECTORY FIXTURE_DIRECTORY');
const profile = JSON.parse(fs.readFileSync(profilePath));
const selected = new Set([0, 20, 21, 22, 45, 180, 390, profile.frames.length - 1]);
for (let index = 0; index < profile.frames.length; index++) {
  if (profile.frames[index].resets.length > 1) for (const offset of [-1, 0, 1]) selected.add(index + offset);
}
const wanted = profile.frames.filter((_, index) => selected.has(index));
const frames = []; fs.mkdirSync(output, { recursive: true });
for (const capture of [...new Set(wanted.map(frame => frame.capture))]) {
  const inventory = videoInventory(resolve(captureDirectory, capture));
  const states = new Map(wanted.filter(frame => frame.capture === capture).map(frame => [frame.captureFrame, frame]));
  for await (const frame of decodeRgb(resolve(captureDirectory, capture), inventory)) {
    const state = states.get(frame.index); if (!state) continue;
    const file = `credits-native-${capture.slice(7, 10)}-${frame.index}.rgb.gz`;
    fs.writeFileSync(resolve(output, file), gzipSync(frame.rgb, { level: 9 }));
    frames.push({ capture, captureFrame: frame.index, processLocalMs: state.cycle / 12019,
      card: state.card, width: inventory.width, height: inventory.height,
      resets: state.resets.map(reset => reset.row), file, rgbSha256: sha256(frame.rgb) });
  }
}
assert.equal(frames.length, wanted.length);
fs.writeFileSync(resolve(output, 'credits-native.json'), JSON.stringify({ schema: 1,
  dispatchPicMs: profile.provenance.dispatchPicMs, traceSha256: profile.provenance.traceSha256,
  selection: 'All nine independently observed double-split scans and both neighbors, loading, first active mode, entrance, hold, card change, and terminal page.',
  frames }, null, 2) + '\n');
console.log(JSON.stringify({ frames: frames.length, output }));
