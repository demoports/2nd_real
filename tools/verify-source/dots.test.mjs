import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { DotsEffect } from '../../js/parts/DOTS.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

test('486 mini-balls reproduce the healthy original cursor and isolate seek anchors by profile', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/dots-healthy.json', import.meta.url)));
  // Build the zero-cursor family first, then interleave another profile after
  // the healthy family. Shared checkpoints must not contaminate either run.
  const ideal = new DotsEffect({ pacing: 'ideal' });
  const healthy = new DotsEffect({ pacing: '486dx33' });
  const slower = new DotsEffect({ pacing: '386dx33' });
  assert.equal(ideal.sequence, 0);
  assert.equal(slower.sequence, 0);
  const screen = new IndexedFramebuffer();
  for (const effect of [healthy, new DotsEffect({ pacing: '486dx33' })]) {
    assert.equal(effect.sequence, manifest.initialCursor);
    for (const sample of [...manifest.frames, ...manifest.frames.toReversed()]) {
      const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${sample.file}`, import.meta.url)));
      assert.equal(createHash('sha256').update(expected).digest('hex'), sample.rgbSha256);
      effect.render(screen, sample.localRetrace / 70);
      assert.equal(effect.frame, sample.drawFrame);
      const actual = Buffer.alloc(320 * 200 * 3);
      for (let pixel = 0; pixel < screen.pixels.length; pixel++) {
        for (let channel = 0; channel < 3; channel++) {
          actual[pixel * 3 + channel] = vga6ToRgb8(screen.palette[screen.pixels[pixel] * 3 + channel] >>> 2);
        }
      }
      assert.deepEqual(actual, expected, `healthy capture frame ${sample.captureFrame}`);
    }
    effect.reset();
    assert.equal(effect.sequence, manifest.initialCursor);
  }
});
