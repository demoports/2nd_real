#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRenderer, compare, expand, commonRaster, png, readImage, sha256 } from './common.mjs';

const directory = await mkdtemp(resolve(tmpdir(), 'second-reality-harness-test-'));
const renderer = await createRenderer();
const frame = renderer.render(40);
const equal = compare(frame, frame);
assert.equal(equal.exact, true);
assert.equal(equal.changedPixels, 0);
assert.equal(equal.rmse, 0);
const changed = { ...frame, rgb: Buffer.from(frame.rgb) };
changed.rgb[0] ^= 1;
const mismatch = compare(frame, changed);
assert.equal(mismatch.changedPixels, 1);
assert.equal(mismatch.changedChannels, 1);
assert.equal(mismatch.maxError, 1);
assert.deepEqual(mismatch.bounds, { x: 0, y: 0, width: 1, height: 1 });
const doubled = expand(frame, frame.width * 2, frame.height * 2);
assert.equal(doubled.rgb[0], frame.rgb[0]);
assert.deepEqual(doubled.rgb.subarray(0, 3), doubled.rgb.subarray(3, 6));
assert.throws(() => expand(frame, frame.width + 1, frame.height));
assert.equal(compare(frame, doubled).dimensionMismatch, true);
const normalized = commonRaster(doubled, frame);
assert.equal(compare(normalized.reference, normalized.candidate).exact, true);
const filename = resolve(directory, 'roundtrip.png');
await writeFile(filename, png(frame.rgb, frame.width, frame.height));
assert.equal(compare(frame, readImage(filename)).exact, true);

// Exercise production Canvas palette/presentation conversion using an in-memory Canvas2D sink.
globalThis.document = { createElement() {
  const canvas = { width: 0, height: 0 };
  canvas.getContext = () => ({
    createImageData(width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
    putImageData(data) { canvas.rgba = Buffer.from(data.data); },
  });
  return canvas;
} };
for (const time of [40, 340, 700]) {
  const expected = renderer.render(time);
  const canvas = renderer.demo.screen.renderCanvas();
  const presentedRgb = Buffer.alloc(expected.rgb.length);
  for (let i = 0; i < expected.rgb.length / 3; i++) canvas.rgba.copy(presentedRgb, i * 3, i * 4, i * 4 + 3);
  assert.deepEqual(presentedRgb, expected.rgb, `Canvas presentation mismatch at ${time}s`);
}
delete globalThis.document;

// Seek reconstruction and forward rendering must reach the same scene midpoint pixels.
const checkpoints = renderer.demo.scenes.filter(scene => Number.isFinite(scene.endTime)).map(scene => ({
  id: scene.id, time: scene.startTime + Math.min(1, (scene.endTime - scene.startTime) / 2),
}));
const forward = checkpoints.map(({ id, time }) => ({ id, time, hash: sha256(renderer.render(time).rgb) }));
for (const point of [...forward].reverse()) assert.equal(sha256(renderer.render(point.time).rgb), point.hash, `Seek mismatch: ${point.id}`);

// Encode a known 70 Hz lossless sequence and verify the streaming comparator detects every frame.
const frames = Array.from({ length: 8 }, (_, i) => renderer.render(40 + i / 70));
const video = resolve(directory, 'synthetic.avi');
const encoded = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${frame.width}x${frame.height}`, '-r', '70', '-i', 'pipe:0', '-c:v', 'ffv1', '-pix_fmt', 'bgr0', video], { input: Buffer.concat(frames.map(f => f.rgb)), maxBuffer: 16 * 1024 * 1024 });
assert.equal(encoded.status, 0, String(encoded.stderr));
const tool = resolve(dirname(fileURLToPath(import.meta.url)), 'compare-video.mjs');
const compared = spawnSync(process.execPath, [tool, '--video', video, '--offset', '40', '--out', resolve(directory, 'video')], { encoding: 'utf8' });
assert.equal(compared.status, 0, compared.stderr + compared.stdout);
const summary = JSON.parse(await readFile(resolve(directory, 'video/summary.json'), 'utf8'));
assert.equal(summary.comparedFrames, 8);
assert.equal(summary.exactFrames, 8);
const excessive = spawnSync(process.execPath, [tool, '--video', video, '--offset', '40', '--frames', '9', '--out', resolve(directory, 'invalid-range')], { encoding: 'utf8' });
assert.notEqual(excessive.status, 0);
assert.match(excessive.stderr, /exceeds the available reference frames/);
console.log(JSON.stringify({ passed: true, testedSceneMidpoints: checkpoints.length, syntheticVideoFrames: 8, directory }));
