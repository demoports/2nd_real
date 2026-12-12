#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { args } from './common.mjs';
import { readNativeTrace, videoInventory, fileSha256 } from './native-reference.mjs';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS } from '../../js/runtime/LOADER_TIMING.js';

const options = args();
if (options.help) {
  console.log('node tools/verify/native-manifest.mjs [--out .verification/native/manifest.json] [--trace TRACE.jsonl] [--capture CAPTURE_DIR] [--healthy-trace TRACE.jsonl] [--healthy-video VIDEO.avi]\nValidate all capture dimensions/counts, bind every frame to recorded PIC time, and prepare the explicit healthy-DOTS reference substitution.');
  process.exit(0);
}
const output = resolve(options.out ?? '.verification/native/manifest.json');
const normalTracePath = resolve(options.trace ?? '.verification/reference/trace-enabled/events.jsonl');
const healthyTracePath = resolve(options['healthy-trace'] ?? '.verification/reference/trace-dots-start3/events.jsonl');
const normalDirectory = resolve(options.capture ?? '.verification/reference/capture');
const healthyVideo = resolve(options['healthy-video'] ?? '.verification/reference/control-dots-start3/second_003.avi');
const [normal, healthy] = await Promise.all([readNativeTrace(normalTracePath), readNativeTrace(healthyTracePath)]);
const names = Array.from({ length: 13 }, (_, i) => `second_${String(i + 1).padStart(3, '0')}.avi`);
const files = [];
for (const name of names) {
  const path = resolve(normalDirectory, name), frames = normal.videos.get(name);
  assert.ok(frames, `Missing canonical frame clock ${name}`);
  const inventory = videoInventory(path, frames);
  files.push({ name, path, sha256: await fileSha256(path), ...inventory, clock: frames });
  console.error(`Validated ${name}: ${frames.length} native frames`);
}
assert.equal(files.reduce((sum, f) => sum + f.frames, 0), 69091, 'Pinned full normal graphics coverage');
const healthyFrames = healthy.videos.get('second_003.avi').filter(frame => frame.process === 7);
assert.equal(healthyFrames.length, 2586, 'Complete healthy DOTS process coverage');
healthyFrames.forEach((frame, i) => assert.equal(frame.frame, i));
const normalDispatchPicMs = normal.dispatches.get(15), healthyDispatchPicMs = healthy.dispatches.get(7);
assert.ok(Number.isFinite(normalDispatchPicMs) && Number.isFinite(healthyDispatchPicMs));
for (const frame of healthyFrames) {
  frame.mappedPicMs = normalDispatchPicMs + frame.picMs - healthyDispatchPicMs;
  assert.ok(frame.mappedPicMs < NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS, 'Healthy process finishes before WATER visibility');
}
const healthyInventory = videoInventory(healthyVideo);
assert.equal(healthyInventory.width, 320); assert.equal(healthyInventory.height, 200);
assert.ok(healthyInventory.frames >= healthyFrames.length);
const healthySha256 = await fileSha256(healthyVideo);
fs.mkdirSync(dirname(output), { recursive: true });
const cache = resolve(dirname(output), 'healthy-dots.rgb'), cacheMetadata = `${cache}.json`;
const cacheIdentity = { videoSha256: healthySha256, width: 320, height: 200, frames: healthyFrames.length };
let cached;
try { cached = JSON.parse(fs.readFileSync(cacheMetadata)); } catch { /* Build the lossless cache below. */ }
const bytes = healthyFrames.length * 320 * 200 * 3;
let validCache = cached && Object.entries(cacheIdentity).every(([key, value]) => cached[key] === value)
  && fs.existsSync(cache) && fs.statSync(cache).size === bytes;
if (validCache) validCache = cached.rgbSha256 === await fileSha256(cache);
if (!validCache) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-i', healthyVideo, '-map', '0:v:0', '-frames:v', String(healthyFrames.length),
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-y', cache], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.equal(fs.statSync(cache).size, bytes);
  cached = { ...cacheIdentity, rgbSha256: await fileSha256(cache) };
  fs.writeFileSync(cacheMetadata, JSON.stringify(cached, null, 2) + '\n');
}
const firstPicMs = healthyFrames[0].mappedPicMs, endPicMs = NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS;
const replaced = files.flatMap(file => file.clock.filter(frame => frame.picMs >= firstPicMs && frame.picMs < endPicMs)
  .map(frame => ({ file: file.name, frame: frame.frame })));
assert.equal(replaced.length, 2600); assert.ok(replaced.every(frame => frame.file === 'second_008.avi'));
const manifest = {
  schema: 1, scope: 'Every normal-route graphical capture frame, plus every healthy START3 DOTS frame; native PIC clock and zero pixel tolerance.',
  clock: { normalTrace: normalTracePath, normalTraceSha256: normal.sha256,
    referenceEpochPicMs: NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs,
    musicClockTraceSha256: NATIVE_486_CLOCK_PROVENANCE.traceSha256,
    formula: 'portTime = (recordedPicMs - referenceEpochPicMs) / 1000' },
  normalization: '640x400 reference may exactly duplicate a 320x400 source pixel horizontally. No vertical scaling, resampling or tolerance.',
  normalFrames: 69091, files,
  excludedNonGraphics: [...normal.videos].filter(([name]) => !names.includes(name)).map(([name, frames]) => ({ name, frames: frames.length, reason: 'DOS text setup or exit, outside the demo graphics route.' })),
  healthy: { policy: 'User-selected healthy released START3 replaces the original normal-route uninitialized-cursor corruption. At each normal sample, use the last completed healthy frame at the transplanted process clock; hold its terminal frame until WATER. Independently compare every healthy frame at its own transplanted completion epoch.',
    trace: healthyTracePath, traceSha256: healthy.sha256, path: healthyVideo, sha256: healthySha256,
    inventory: healthyInventory, cache, cacheSha256: cached.rgbSha256, normalDispatchPicMs, healthyDispatchPicMs,
    formula: 'mappedPicMs = normal MINVBALL dispatch + healthy recordedPicMs - healthy MINVBALL dispatch',
    firstPicMs, endPicMs, replacedNormalFrames: replaced.length, replacedFirst: replaced[0], replacedLast: replaced.at(-1),
    supplementalFrames: healthyFrames.length, clock: healthyFrames },
};
fs.writeFileSync(output, JSON.stringify(manifest) + '\n');
console.log(JSON.stringify({ output, normalFrames: manifest.normalFrames, substitutedNormalFrames: replaced.length,
  supplementalHealthyFrames: healthyFrames.length, normalTraceSha256: normal.sha256, healthyTraceSha256: healthy.sha256 }));
