import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { completedFrameAt, validateFrameInventory, nativeRaster, decodeRgb, videoInventory } from './native-reference.mjs';

test('reference timing selects the preceding completed frame and never searches later states', () => {
  const frames = [1, 2, 4].map((mappedPicMs, frame) => ({ mappedPicMs, frame }));
  assert.throws(() => completedFrameAt(frames, 0.999));
  assert.equal(completedFrameAt(frames, 1).frame, 0);
  assert.equal(completedFrameAt(frames, 3.999).frame, 1);
  assert.equal(completedFrameAt(frames, 4).frame, 2);
  assert.equal(completedFrameAt(frames, 500).frame, 2);
});

test('inventory rejects changed dimensions, repeated PTS and incomplete trace coverage', () => {
  const frames = [0, 1].map(pts => ({ width: 320, height: 200, pts }));
  assert.deepEqual(validateFrameInventory(frames, frames), { width: 320, height: 200, frames: 2 });
  assert.throws(() => validateFrameInventory([frames[0], { ...frames[1], width: 640 }]));
  assert.throws(() => validateFrameInventory([frames[0], frames[0]]));
  assert.throws(() => validateFrameInventory(frames, frames.slice(0, 1)));
  assert.throws(() => validateFrameInventory(frames.slice(0, 1), frames));
});

test('native normalization duplicates only the verified horizontal VGA raster', () => {
  const frame = { width: 320, height: 400, rgb: Buffer.alloc(320 * 400 * 3) };
  frame.rgb.set([1, 2, 3, 4, 5, 6]);
  const output = nativeRaster(frame, 640, 400);
  assert.deepEqual([...output.rgb.subarray(0, 12)], [1, 2, 3, 1, 2, 3, 4, 5, 6, 4, 5, 6]);
  const wrongMode = { width: 320, height: 200, rgb: Buffer.alloc(320 * 200 * 3) };
  assert.equal(nativeRaster(wrongMode, 640, 400), wrongMode);
});

test('RGB decoder rejects both early EOF and unexpected extra reference frames', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-reference-'));
  try {
    const video = path.join(directory, 'two.avi');
    const encoded = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=16x16:r=70',
      '-frames:v', '2', '-c:v', 'rawvideo', '-pix_fmt', 'bgr24', '-y', video]);
    assert.equal(encoded.status, 0, String(encoded.stderr));
    const inventory = videoInventory(video), consume = async expected => {
      let count = 0;
      for await (const frame of decodeRgb(video, { ...inventory, frames: expected })) { assert.equal(frame.rgb.length, 768); count++; }
      return count;
    };
    assert.equal(await consume(2), 2);
    await assert.rejects(consume(3), /complete reference stream/);
    await assert.rejects(consume(1), /more frames/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
